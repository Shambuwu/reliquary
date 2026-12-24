using Microsoft.Diagnostics.Runtime;
using Microsoft.Diagnostics.Runtime.Interfaces;
using System.Diagnostics;
using System.Text.Json;

sealed class Fixture
{
    internal static Fixture Instance { get; } = new Fixture();
    internal ulong? Local { get; set; } = 76561198000000001UL;
    internal List<Seat> Players { get; set; } = new List<Seat> {
        new Seat(76561198000000000UL), new Seat(76561198000000001UL), new Seat(ulong.MaxValue)
    };
    internal Dictionary<int,Rng> Rngs { get; set; } = new() {
        [2]=new Rng { state0=ulong.MaxValue,state1=9007199254740993UL,state2=9007199254740992UL,state3=0 }
    };
    internal List<Event> Events { get; set; } = new() {
        new Event { playerId=76561198000000001UL, choice=new Choice { type=2,playerId=76561198000000000UL } }
    };
}
sealed record Seat(ulong NetId);
struct Rng { public ulong state0,state1,state2,state3; }
struct Choice { public int type; public ulong? playerId; }
struct Event { public ulong? playerId; public Choice? choice; }
static class Program
{
    static IClrValue Field(IClrValue obj,string name)
        => obj.ReadObjectField(name);
    static IClrValue Struct(IClrValue obj,string name)
        => obj.ReadValueTypeField(name);
    static ulong? U64Nullable(IClrValue obj,string name)
    {
        IClrValue n=Struct(obj,name);
        return n.ReadField<bool>("hasValue") ? n.ReadField<ulong>("value") : null;
    }
    static void Assert(bool condition,string label) { if (!condition) throw new Exception(label); }
    static int Main(string[] args)
    {
        if(args.SequenceEqual(new[]{"fixture"}))
        {
            Console.WriteLine("ready:"+Fixture.Instance.Players.Count);
            Console.ReadLine();
            GC.KeepAlive(Fixture.Instance);
            return 0;
        }
        // Only a child running this synthetic fixture. Never the live game.
        string executable=Environment.ProcessPath ?? throw new Exception("No executable");
        var psi=new ProcessStartInfo(executable) { UseShellExecute=false, RedirectStandardInput=true,RedirectStandardOutput=true };
        if(Path.GetFileNameWithoutExtension(executable)=="dotnet")psi.ArgumentList.Add(typeof(Program).Assembly.Location);
        psi.ArgumentList.Add("fixture");
        using var child=Process.Start(psi)??throw new Exception("No child process");
        try
        {
            Assert(child.StandardOutput.ReadLine()=="ready:3","fixture not ready");
            if(!OperatingSystem.IsWindows())throw new PlatformNotSupportedException("Windows PSS only");
            var sw=Stopwatch.StartNew();
            // Windows PSS snapshot of ONLY our synthetic child. Do not use
            // this fixture to attach to a live game or arbitrary process.
            using DataTarget target=DataTarget.CreateSnapshotAndAttach(child.Id);
            var runtime=target.ClrVersions.Single().CreateRuntime();
            var module=runtime.EnumerateModules().Single(m=>m.Name!=null && m.Name.EndsWith("LosslessSnapshotProof.dll",StringComparison.Ordinal));
            var type=module.GetTypeByName("Fixture")??throw new Exception("Fixture type not found");
            var field=type.GetStaticFieldByName("<Instance>k__BackingField")??throw new Exception("No fixture root");
            IClrValue root=field.ReadObject(runtime.AppDomains.Single());
            Assert(root.IsValid&&!root.IsNull,"invalid root");
            ulong? local=U64Nullable(root,"<Local>k__BackingField");
            Assert(local==76561198000000001UL,"nullable local");
            var list=Field(root,"<Players>k__BackingField");
            var items=Field(list,"_items").AsArray();
            Assert(list.ReadField<int>("_size")==3,"roster count");
            ulong[] ids=Enumerable.Range(0,3).Select(i=>items.GetObjectValue(i).ReadField<ulong>("<NetId>k__BackingField")).ToArray();
            Assert(ids.SequenceEqual(new[]{76561198000000000UL,76561198000000001UL,ulong.MaxValue}),"lossless roster");
            var dict=Field(root,"<Rngs>k__BackingField");
            Assert(dict.ReadField<int>("_count")==1,"rng count");
            var entry=Field(dict,"_entries").AsArray().GetStructValue(0);
            Assert(entry.ReadField<int>("key")==2,"rng key");
            var rng=Struct(entry,"value");
            Assert(rng.ReadField<ulong>("state0")==ulong.MaxValue && rng.ReadField<ulong>("state1")==9007199254740993UL &&
              rng.ReadField<ulong>("state2")==9007199254740992UL && rng.ReadField<ulong>("state3")==0,"exact RNG words");
            var ev=Field(Field(root,"<Events>k__BackingField"),"_items").AsArray().GetStructValue(0);
            Assert(U64Nullable(ev,"playerId")==local,"event owner");
            var choice=Struct(ev,"choice");
            Assert(choice.ReadField<bool>("hasValue"),"choice exists");
            var inner=Struct(choice,"value");
            Assert(inner.ReadField<int>("type")==2 && U64Nullable(inner,"playerId")==ids[0],"nested choice exact");
            Console.WriteLine(JsonSerializer.Serialize(new{status="ok",exactValuesVerified=3,snapshotMs=sw.ElapsedMilliseconds}));
            return 0;
        }
        finally
        {
            child.StandardInput.WriteLine();
            if(!child.WaitForExit(3000))child.Kill();
        }
    }
}
