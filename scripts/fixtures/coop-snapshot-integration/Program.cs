using Microsoft.Diagnostics.Runtime;
using Microsoft.Diagnostics.Runtime.Interfaces;
using System.Diagnostics;
using System.Text.Json.Nodes;

internal static class IntegrationProof
{
    static int Main(string[] args)
    {
        if(args.SequenceEqual(new[]{"fixture"})){
            MegaCrit.Sts2.Core.Runs.RunManager.Instance.Populate();
            Console.WriteLine("ready:"+MegaCrit.Sts2.Core.Context.LocalContext.NetId);
            Console.ReadLine();
            GC.KeepAlive(MegaCrit.Sts2.Core.Runs.RunManager.Instance);
            return 0;
        }
        if(!OperatingSystem.IsWindows())return 2;
        string executable=Environment.ProcessPath??throw new Exception("No executable");
        var psi=new ProcessStartInfo(executable){UseShellExecute=false,RedirectStandardInput=true,RedirectStandardOutput=true};
        if(Path.GetFileNameWithoutExtension(executable)=="dotnet")psi.ArgumentList.Add(typeof(IntegrationProof).Assembly.Location);
        psi.ArgumentList.Add("fixture");
        using var child=Process.Start(psi)??throw new Exception("Fixture failed");
        try{
            if(child.StandardOutput.ReadLine()!="ready:76561198000000001")throw new Exception("Fixture not ready");
            var clock=Stopwatch.StartNew();
            void Phase(string name)=>CapturePhaseTrace.Write(name,clock.Elapsed.TotalMilliseconds);
            JsonObject result;
            Phase("snapshot-enter");
            using(DataTarget target=DataTarget.CreateSnapshotAndAttach(child.Id)){
            Phase("snapshot-return");
            var runtime=target.ClrVersions.Single().CreateRuntime();
            Phase("clr-ready");
            var module=runtime.EnumerateModules().Single(m=>m.Name!=null&&m.Name.EndsWith("CoopSnapshotIntegrationProof.dll",StringComparison.Ordinal));
            var domain=runtime.AppDomains.Single();
            var m=module.GetTypeByName("MegaCrit.Sts2.Core.Runs.RunManager")!.GetStaticFieldByName("<Instance>k__BackingField")!.ReadObject(domain);
            IClrValue local=module.GetTypeByName("MegaCrit.Sts2.Core.Context.LocalContext")!.GetStaticFieldByName("<NetId>k__BackingField")!.ReadStruct(domain);
            if(!Slot.Member(local,"hasValue").Bool())throw new Exception("Fixture local ID absent");
            string id=Slot.Member(local,"value").ULong().ToString();
            var replay=TypedMemory.Required(TypedMemory.Required(m,"CombatReplayWriter",true),"_replay");
            string token=replay.Address.ToString();
            result=GameSnapshot.Read(m,id,replay.Address,token,6,77);
            result["status"]="observed";
            ulong checkpointAddress=ulong.Parse(result["checkpointAddress"]!.GetValue<string>());
            var cached=GameSnapshot.Read(m,id,replay.Address,token,6,77,false,checkpointAddress);
            if(cached["checkpoint"] is not null || cached["checkpointAddress"]!.GetValue<string>()!=result["checkpointAddress"]!.GetValue<string>())
                throw new Exception("Immutable checkpoint cache proof failed");
            bool refused = false;
            try { GameSnapshot.Read(m,id,replay.Address,token,6,77,false,checkpointAddress+1); }
            catch(SnapshotFailure ex) when(ex.Stage=="checkpoint-address") { refused=true; }
            if(!refused)throw new Exception("Changed checkpoint reference not rejected");
            Phase("graph-complete");
            }
            Phase("snapshot-dispose");
            // Only synthetic fixture data to the test process. Production
            // GameSnapshot.Read has exactly this entry point after PID checks.
            Console.WriteLine(result.ToJsonString());
            return 0;
        }
        finally { child.StandardInput.WriteLine();if(!child.WaitForExit(3000))child.Kill(); }
    }
}
