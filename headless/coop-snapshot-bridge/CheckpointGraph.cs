using Microsoft.Diagnostics.Runtime;
using Microsoft.Diagnostics.Runtime.Interfaces;
using System.Globalization;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;

// Export only the pinned SerializableRun serializer field graph. The output
// is a small, typed representation of Scry get()/array() values, allowing
// the existing TypeScript checkpoint projector to reuse every existing
// validation, converter rule and exact numeric JSON encoder.
internal sealed class CheckpointGraph
{
    private readonly JsonObject objects, enums;
    private int nodes;
    internal CheckpointGraph()
    {
        using var resource=typeof(CheckpointGraph).Assembly.GetManifestResourceStream("CoopSnapshotBridge.checkpointSchema.json")
            ??throw new SnapshotFailure("schema");
        var schema=JsonNode.Parse(resource)?.AsObject()??throw new SnapshotFailure("schema");
        objects=schema["objects"]!.AsObject(); enums=schema["enums"]!.AsObject();
    }
    internal JsonObject Read(IClrValue root)
    {
        TypedMemory.RequireClass(root,"MegaCrit.Sts2.Core.Saves.SerializableRun");
        return Object("SerializableRun",root,0);
    }
    private void Limit(int depth)
    {
        if(++nodes>150_000||depth>48)throw new SnapshotFailure("checkpoint-limit");
    }
    private JsonNode? Read(string type,Slot slot,int depth,bool nullable=false)
    {
        Limit(depth);
        if(type.EndsWith('?'))
        {
            var value=slot.Nullable();
            return value.HasValue?Read(type[..^1],value.Value,depth+1):null;
        }
        if(enums.ContainsKey(type))return JsonValue.Create(slot.Enum());
        switch(type)
        {
            case "int":return JsonValue.Create(slot.Int());
            case "long":return JsonValue.Create(slot.Long().ToString(CultureInfo.InvariantCulture));
            case "ulong":return JsonValue.Create(slot.ULong().ToString(CultureInfo.InvariantCulture));
            case "bool":return JsonValue.Create(slot.Bool());
            case "float":return JsonValue.Create(float.IsFinite(slot.Float())?slot.Float():throw new SnapshotFailure("float"));
            case "double":return JsonValue.Create(double.IsFinite(slot.Double())?slot.Double():throw new SnapshotFailure("double"));
            case "string":
                if(slot.Reference().IsNull&&nullable)return null;
                return JsonValue.Create(slot.Text());
        }
        // Value types and refs use different ClrMD paths. Nullable refs may
        // explicitly be null; missing fields and non-null unsupported shapes
        // are never converted to an empty list/default value.
        var valueObj=slot.Type?.IsValueType==true ? slot.Struct():slot.Reference();
        if(valueObj.IsNull)
        {
            if(nullable)return null;
            throw new SnapshotFailure("checkpoint-null");
        }
        if(!valueObj.IsValid)throw new SnapshotFailure("checkpoint-object");
        if(type=="ModelId")return Model(valueObj);
        if(type.StartsWith("List<",StringComparison.Ordinal)&&type.EndsWith('>'))
            return TypedMemory.ListNode(valueObj,8192,s=>Read(type[5..^1],s,depth+1));
        if(type.EndsWith("[]",StringComparison.Ordinal))
        {
            if(!valueObj.IsArray)throw new SnapshotFailure("checkpoint-array");
            var arr=valueObj.AsArray();
            if(arr.Rank!=1||arr.Length>8192)throw new SnapshotFailure("checkpoint-array");
            var cells=new JsonArray();
            for(int i=0;i<arr.Length;i++)cells.Add(Read(type[..^2],Slot.At(arr,i),depth+1));
            return TypedMemory.Array(cells);
        }
        if(type.StartsWith("Dictionary<",StringComparison.Ordinal))
        {
            var (key,item)=DictionaryTypes(type);
            return Dictionary(valueObj,k=>Read(key,k,depth+1),v=>Read(item,v,depth+1));
        }
        return Object(type,valueObj,depth+1);
    }
    internal static JsonObject Model(IClrValue value)
    {
        TypedMemory.RequireClass(value,"MegaCrit.Sts2.Core.Models.ModelId");
        return TypedMemory.Node(TypedMemory.Name(value),new(){
            ["Category"]=Slot.Member(value,"Category",true).Text(256),
            ["Entry"]=Slot.Member(value,"Entry",true).Text(256)
        });
    }
    private JsonObject Object(string schemaType,IClrValue obj,int depth)
    {
        Limit(depth);
        if(objects[schemaType] is not JsonArray fields)throw new SnapshotFailure("checkpoint-schema");
        var members=new JsonObject();
        foreach(var f in fields)
        {
            var field=f!.AsArray();
            string member=field[0]!.GetValue<string>(),type=field[2]!.GetValue<string>();
            bool nullable=field[3]!.GetValue<bool>(),auto=field[4]!.GetValue<bool>();
            string? special=field[5]?.GetValue<string>();
            if(special=="drawings")continue; // exclusively presentation, ignored by projector
            // AncientChoiceHistoryEntry.TextKey is computed from Title.LocEntryKey;
            // the TS projector derives it from that exact captured value.
            if(schemaType=="AncientChoiceHistoryEntry" && member=="TextKey")continue;
            try {
            Slot slot;
            if(schemaType=="LocString" && (member=="LocTable"||member=="LocEntryKey"))
            {
                string captured=member=="LocTable"?"<locTable>P":"<locEntryKey>P";
                slot=obj.Type?.GetFieldByName(member)!=null?Slot.Member(obj,member):Slot.Member(obj,captured);
            }
            else slot=Slot.Member(obj,member,auto);
            if(special=="locvars")
            {
                var vars=slot.Reference();
                if(vars.IsNull)members[member]=null;
                else members[member]=Dictionary(vars,k=>JsonValue.Create(k.Text()),LocVariable);
            }
            else members[member]=Read(type,slot,depth+1,nullable);
            } catch(SnapshotFailure e) {
                if(e.Stage.StartsWith("checkpoint:",StringComparison.Ordinal))throw;
                throw new SnapshotFailure("checkpoint:"+schemaType+"."+member+":"+e.Stage);
            }
        }
        return TypedMemory.Node(TypedMemory.Name(obj),members);
    }
    private static (string,string) DictionaryTypes(string type)
    {
        string args=type[11..^1];int depth=0;
        for(int i=0;i<args.Length;i++)
        {
            if(args[i]=='<')depth++;
            else if(args[i]=='>')depth--;
            else if(args[i]==','&&depth==0)return (args[..i].Trim(),args[(i+1)..].Trim());
        }
        throw new SnapshotFailure("dictionary-type");
    }
    private static JsonObject Dictionary(IClrValue obj,Func<Slot,JsonNode?> readKey,Func<Slot,JsonNode?> readValue)
    {
        if(!TypedMemory.Name(obj).StartsWith("System.Collections.Generic.Dictionary",StringComparison.Ordinal))
            throw new SnapshotFailure("dictionary-type");
        int count=Slot.Member(obj,"_count").Int(),free=Slot.Member(obj,"_freeCount").Int(),version=Slot.Member(obj,"_version").Int();
        var entries=Slot.Member(obj,"_entries").Reference();
        if(count<0||count>8192||free<0||free>count)throw new SnapshotFailure("dictionary-size");
        if((count>0&&entries.IsNull)||(!entries.IsNull&&(!entries.IsArray||entries.AsArray().Length<count)))
            throw new SnapshotFailure("dictionary-size");
        var cells=new JsonArray();int holes=0;
        if(!entries.IsNull)
        {
            var array=entries.AsArray();
            for(int i=0;i<count;i++)
            {
                var item=Slot.At(array,i).Struct();int next=Slot.Member(item,"next").Int();
                if(next< -8195 ||next>=count)throw new SnapshotFailure("dictionary-slot");
                var row=new JsonObject{["next"]=next};
                if(next< -1)holes++;
                else {row["key"]=readKey(Slot.Member(item,"key"));row["value"]=readValue(Slot.Member(item,"value"));}
                cells.Add(TypedMemory.Node(TypedMemory.Name(item),row));
            }
        }
        if(holes!=free)throw new SnapshotFailure("dictionary-holes");
        return TypedMemory.Node(TypedMemory.Name(obj),new(){["_count"]=count,["_freeCount"]=free,
            ["_version"]=version,["_entries"]=entries.IsNull?null:TypedMemory.Array(cells)});
    }
    private static JsonObject DecimalNode(decimal value)
    {
        int[] bits=decimal.GetBits(value);
        ulong low=(uint)bits[0]|((ulong)(uint)bits[1]<<32);
        return TypedMemory.Node("System.Decimal",new(){["_flags"]=bits[3],["_hi32"]=(uint)bits[2],
            ["_lo64"]=low.ToString(CultureInfo.InvariantCulture)});
    }
    private static JsonObject DecimalStruct(IClrValue value)
    {
        TypedMemory.RequireClass(value,"System.Decimal");
        return TypedMemory.Node("System.Decimal",new(){["_flags"]=Slot.Member(value,"_flags").Int(),
            ["_hi32"]=Slot.Member(value,"_hi32").UInt(),
            ["_lo64"]=Slot.Member(value,"_lo64").ULong().ToString(CultureInfo.InvariantCulture)});
    }
    // The pinned JSON converter intentionally omits nulls, unsupported CLR
    // types and all DynamicVar subclasses except StringVar (including its
    // subclasses). Do not omit an unreadable supported value or infer types
    // from an untyped JS scalar. This marker is private to the typed bridge.
    private static JsonObject OmittedLocVariable()=>TypedMemory.Node("Reliquary.Projected.OmittedLocalizationVariable",new());
    private static JsonNode? LocVariable(Slot slot)
    {
        var o=slot.Reference();
        if(o.IsNull)return OmittedLocVariable();
        if(!o.IsValid||o.Type is null)throw new SnapshotFailure("localization-variable");
        string type=TypedMemory.Name(o);
        if(type=="System.String")return JsonValue.Create(slot.Text());
        if(type=="System.Boolean")return o.IsBoxedValue?JsonValue.Create(o.ReadBoxedValue<bool>()):throw new SnapshotFailure("localization-variable");
        if(type=="System.Decimal")return o.IsBoxedValue?DecimalNode(o.ReadBoxedValue<decimal>()):throw new SnapshotFailure("localization-variable");
        if(type=="MegaCrit.Sts2.Core.Localization.DynamicVars.DynamicVar")
            return TypedMemory.Node(type,new(){["_baseValue"]=DecimalStruct(Slot.Member(o,"_baseValue").Struct())});
        // StringVar is deliberately tested by assignability in FromDynamicVar.
        // Use the declaring class's exact managed field even for a subclass.
        const string stringVar="MegaCrit.Sts2.Core.Localization.DynamicVars.StringVar";
        int depth=0;
        for(IClrType? t=o.Type;t!=null;t=t.BaseType)
        {
            if(++depth>64||t.Name is null)throw new SnapshotFailure("localization-variable-type");
            if(t.Name==stringVar)
            {
                var field=t.GetFieldByName("<StringValue>k__BackingField")??throw new SnapshotFailure("localization-variable-field");
                var value=new Slot(o,field,null,0);
                return TypedMemory.Node(stringVar,new(){["StringValue"]=value.Reference().IsNull?null:value.Text()});
            }
            // A complete hierarchy proves this is not assignable to StringVar.
            if(t.Name=="System.Object")return OmittedLocVariable();
        }
        throw new SnapshotFailure("localization-variable-type");
    }
}
