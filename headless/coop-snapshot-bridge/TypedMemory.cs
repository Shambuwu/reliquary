using Microsoft.Diagnostics.Runtime;
using Microsoft.Diagnostics.Runtime.Interfaces;
using System.Globalization;
using System.Text.Json.Nodes;

// No memory offsets or untyped process APIs. Every read uses known managed
// metadata, either a specific instance field or a typed array element in an
// immutable diagnostic snapshot. Reference/struct/nullable are distinct.
internal sealed class SnapshotFailure(string stage) : Exception(stage)
{
    internal string Stage { get; } = stage;
}

internal readonly record struct Slot(IClrValue? Parent, IClrInstanceField? Field, IClrArray? Array, int Index)
{
    internal IClrType? Type => Field?.Type ?? Array?.Type.ComponentType;
    internal ClrElementType Element => Type?.IsEnum == true ? Type.AsEnum().ElementType :
        Field?.ElementType ?? Type?.ElementType ?? ClrElementType.Unknown;

    internal static Slot Member(IClrValue obj, string name, bool auto = false)
    {
        if (!obj.IsValid || obj.IsNull || obj.Type is null) throw new SnapshotFailure("object");
        var field = obj.Type.GetFieldByName(name);
        if (field is null && auto) field = obj.Type.GetFieldByName("<" + name + ">k__BackingField");
        if (field is null) throw new SnapshotFailure("field");
        return new Slot(obj, field, null, 0);
    }
    internal static Slot At(IClrArray arr, int index)
    {
        if(index<0||index>=arr.Length)throw new SnapshotFailure("array");
        return new Slot(null,null,arr,index);
    }

    internal T Read<T>(ClrElementType expected) where T:unmanaged
    {
        if (Element != expected) throw new SnapshotFailure("scalar-type");
        return Field is not null ? Parent!.ReadField<T>(Field) : Array!.GetValue<T>(Index);
    }
    internal int Int()=>Read<int>(ClrElementType.Int32);
    internal uint UInt()=>Read<uint>(ClrElementType.UInt32);
    internal ulong ULong()=>Read<ulong>(ClrElementType.UInt64);
    internal long Long()=>Read<long>(ClrElementType.Int64);
    internal bool Bool()=>Read<bool>(ClrElementType.Boolean);
    internal float Float()=>Read<float>(ClrElementType.Float);
    internal double Double()=>Read<double>(ClrElementType.Double);

    internal int Enum()
    {
        if(Type?.IsEnum!=true)throw new SnapshotFailure("enum-type");
        return Element switch {
            ClrElementType.Int32=>Int(),ClrElementType.UInt32=>checked((int)UInt()),
            ClrElementType.Int8=>Read<sbyte>(ClrElementType.Int8),ClrElementType.UInt8=>Read<byte>(ClrElementType.UInt8),
            ClrElementType.Int16=>Read<short>(ClrElementType.Int16),ClrElementType.UInt16=>Read<ushort>(ClrElementType.UInt16),
            _=>throw new SnapshotFailure("enum-type")
        };
    }

    internal IClrValue Reference()
    {
        if(Field is not null && !Field.IsObjectReference && Type?.IsObjectReference!=true && Type?.IsString!=true)
            throw new SnapshotFailure("reference-type");
        if(Array is not null && Type?.IsObjectReference!=true && Type?.IsString!=true)
            throw new SnapshotFailure("reference-type");
        return Field is not null ? Parent!.ReadObjectField(Field) : Array!.GetObjectValue(Index);
    }
    internal IClrValue Struct()
    {
        if(Type?.IsValueType!=true || Type.IsPrimitive || Type.IsEnum)throw new SnapshotFailure("struct-type");
        return Field is not null ? Parent!.ReadValueTypeField(Field) : Array!.GetStructValue(Index);
    }
    internal IClrValue Object()
    {
        var o=Type?.IsValueType==true && !Type.IsPrimitive && !Type.IsEnum?Struct():Reference();
        if(o.IsNull||!o.IsValid||o.Type is null)throw new SnapshotFailure("object");
        return o;
    }
    internal string Text(int max=1_000_000)
    {
        var o=Reference();
        if(o.IsNull||o.Type?.IsString!=true)throw new SnapshotFailure("string-type");
        string? text=o.AsString(max+1);
        return text!=null&&text.Length<=max?text:throw new SnapshotFailure("string-length");
    }
    internal bool IsNullable => Type?.Name?.StartsWith("System.Nullable",StringComparison.Ordinal)==true;
    internal Slot? Nullable()
    {
        if (!IsNullable) throw new SnapshotFailure("nullable-type");
        var obj=Struct();
        return Member(obj,"hasValue").Bool()?Member(obj,"value"):null;
    }
    internal string? OptionalId()
    {
        Slot? s=Nullable();
        return s.HasValue?s.Value.ULong().ToString(CultureInfo.InvariantCulture):null;
    }
}

internal static class TypedMemory
{
    internal static IClrValue Required(IClrValue obj,string name,bool auto=false)=>Slot.Member(obj,name,auto).Object();
    internal static string Name(IClrValue obj)=>obj.Type?.Name??throw new SnapshotFailure("class-name");
    internal static void RequireClass(IClrValue obj,string expected)
    {
        if(Name(obj)!=expected)throw new SnapshotFailure("class");
    }
    internal static (IClrArray Array,int Count,int Version) List(IClrValue obj,int limit)
    {
        if(!Name(obj).StartsWith("System.Collections.Generic.List",StringComparison.Ordinal))throw new SnapshotFailure("list-type");
        int count=Slot.Member(obj,"_size").Int(),version=Slot.Member(obj,"_version").Int();
        var items=Slot.Member(obj,"_items").Reference();
        if(count<0||count>limit||items.IsNull||!items.IsArray)throw new SnapshotFailure("list-size");
        var array=items.AsArray();
        if(array.Rank!=1||array.Length<count)throw new SnapshotFailure("list-size");
        return (array,count,version);
    }
    internal static JsonObject Node(string type,JsonObject fields)=>new(){["$type"]=type,["$fields"]=fields};
    internal static JsonObject Array(JsonArray cells)=>new(){["$array"]=cells};
    internal static JsonObject ListNode(IClrValue obj,int limit,Func<Slot,JsonNode?> read)
    {
        var (array,count,version)=List(obj,limit);
        var cells=new JsonArray();
        for(int i=0;i<count;i++)cells.Add(read(Slot.At(array,i)));
        return Node(Name(obj),new(){["_size"]=count,["_version"]=version,["_items"]=Array(cells)});
    }
}
