using Microsoft.Diagnostics.Runtime;
using Microsoft.Diagnostics.Runtime.Interfaces;
using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

// Runs as a short-lived Windows-only local sidecar. No game code execution,
// process suspension, memory writes, raw heap enumeration, remote telemetry,
// or file dump. The caller supplies only the known game PID and exact
// already-observed MCR identity. PSS captures an immutable VA clone.
internal static class CapturePhaseTrace
{
    internal static void Write(string name,double elapsedMs)
    {
        Console.Error.WriteLine("phase:"+name+":"+elapsedMs.ToString("F2",CultureInfo.InvariantCulture));
        Console.Error.Flush();
    }
}

internal static class Program
{
    static int Main(string[] args)
    {
        if(args.Length!=0||!OperatingSystem.IsWindows())return 2;
        try
        {
            string? line=Console.ReadLine();
            if(line is null||line.Length>4096)throw new SnapshotFailure("request");
            var request=JsonNode.Parse(line)?.AsObject()??throw new SnapshotFailure("request");
            // The reader can be terminated while a synchronous CLR read is busy.
            // Never leave its PSS sidecar running after the owner exits.
            if(request["ownerPid"] is JsonValue ownerValue){
                int ownerPid=ownerValue.GetValue<int>();
                if(ownerPid<=0||ownerPid==Environment.ProcessId)throw new SnapshotFailure("owner");
                var owner=Process.GetProcessById(ownerPid);
                _=Task.Run(async()=>{try{await owner.WaitForExitAsync();}finally{Environment.Exit(0);}});
            }
            int pid=request["pid"]?.GetValue<int>()??0;
            string directory=request["gameDir"]?.GetValue<string>()??"";
            string token=request["replayToken"]?.GetValue<string>()??"";
            int eventCount=request["eventCount"]?.GetValue<int>()??-1;
            long time=request["runStartTime"]?.GetValue<long>()??0;
            bool includeCheckpoint=request["includeCheckpoint"]?.GetValue<bool>()??true;
            ulong? expectedCheckpoint=includeCheckpoint?null:Address(request["checkpointAddress"]?.GetValue<string>()??"");
            if(pid<=0||pid==Environment.ProcessId||eventCount<0||eventCount>16384||time<=0||
               request["version"]?.GetValue<string>()!="v0.115.0"||request["commit"]?.GetValue<string>()!="5b7e59a8")
                throw new SnapshotFailure("request");
            using(var game=Process.GetProcessById(pid))
            {
                string path=game.MainModule?.FileName??throw new SnapshotFailure("game-process");
                if(!Path.GetFileName(path).Equals("SlayTheSpire2.exe",StringComparison.OrdinalIgnoreCase)||
                  !Path.GetFullPath(Path.GetDirectoryName(path)!).TrimEnd(Path.DirectorySeparatorChar)
                   .Equals(Path.GetFullPath(directory).TrimEnd(Path.DirectorySeparatorChar),StringComparison.OrdinalIgnoreCase))
                    throw new SnapshotFailure("game-process");
            }
            ulong replayAddress=Address(token);
            var sw=Stopwatch.StartNew();
            void Phase(string name)=>CapturePhaseTrace.Write(name,sw.Elapsed.TotalMilliseconds);
            Phase("snapshot-enter");
            JsonObject result;
            var phases=new JsonObject();
            using (DataTarget target=DataTarget.CreateSnapshotAndAttach(pid))
            {
            phases["snapshot-return"]=sw.Elapsed.TotalMilliseconds;Phase("snapshot-return");
            var runtime=target.ClrVersions.Single().CreateRuntime();
            phases["clr-ready"]=sw.Elapsed.TotalMilliseconds;Phase("clr-ready");
            var module=runtime.EnumerateModules().Single(m=>m.Name!=null&&
                Path.GetFileName(m.Name).Equals("sts2.dll",StringComparison.OrdinalIgnoreCase));
            var domain=runtime.AppDomains.Single();
            var managerType=module.GetTypeByName("MegaCrit.Sts2.Core.Runs.RunManager")??throw new SnapshotFailure("run-manager");
            var instance=managerType.GetStaticFieldByName("<Instance>k__BackingField")??throw new SnapshotFailure("run-manager");
            IClrValue manager=instance.ReadObject(domain);
            TypedMemory.RequireClass(manager,"MegaCrit.Sts2.Core.Runs.RunManager");
            var localType=module.GetTypeByName("MegaCrit.Sts2.Core.Context.LocalContext")??throw new SnapshotFailure("local-id");
            var localField=localType.GetStaticFieldByName("<NetId>k__BackingField")??throw new SnapshotFailure("local-id");
            IClrValue local=localField.ReadStruct(domain);
            if(!Slot.Member(local,"hasValue").Bool())throw new SnapshotFailure("local-id");
            string localId=Slot.Member(local,"value").ULong().ToString(CultureInfo.InvariantCulture);
            result=GameSnapshot.Read(manager,localId,replayAddress,token,eventCount,time,includeCheckpoint,expectedCheckpoint);
            phases["graph-complete"]=sw.Elapsed.TotalMilliseconds;Phase("graph-complete");
            } // Release the OS snapshot before JSON encoding or pipe delivery.
            phases["snapshot-dispose"]=sw.Elapsed.TotalMilliseconds;Phase("snapshot-dispose");
            result["timings"]=phases;
            result["status"]="observed";
            result["captureMs"]=sw.ElapsedMilliseconds;
            string json=result.ToJsonString();
            if(Encoding.UTF8.GetByteCount(json)>32*1024*1024)throw new SnapshotFailure("response-size");
            // Only private parent pipe. No raw fields in diagnostics/stderr.
            Console.WriteLine(json);
            return 0;
        }
        catch(SnapshotFailure e)
        {
            Console.WriteLine(JsonSerializer.Serialize(new{status="incomplete",stage=e.Stage}));
            return 0;
        }
        catch
        {
            Console.WriteLine("{\"status\":\"incomplete\",\"stage\":\"snapshot-read\"}");
            return 0;
        }
    }

    private static ulong Address(string token)
    {
        bool prefixed=token.StartsWith("0x",StringComparison.OrdinalIgnoreCase);
        bool hex=prefixed||token.Any(c=>c is >= 'a' and <= 'f' or >= 'A' and <= 'F');
        if(!ulong.TryParse(prefixed?token[2..]:token,hex?NumberStyles.AllowHexSpecifier:NumberStyles.None,
             CultureInfo.InvariantCulture,out ulong address)||address==0)throw new SnapshotFailure("replay-address");
        return address;
    }
}

internal static class GameSnapshot
{
    internal static JsonObject Read(IClrValue manager,string localId,ulong replayAddress,string token,int eventCount,long time,bool includeCheckpoint=true,ulong? expectedCheckpoint=null)
    {
        if(Slot.Member(manager,"_startTime").Long()!=time)throw new SnapshotFailure("run-time");
        IClrValue net=TypedMemory.Required(manager,"NetService",true);
        string? role=TypedMemory.Name(net) switch{
            "MegaCrit.Sts2.Core.Multiplayer.NetHostGameService"=>"host",
            "MegaCrit.Sts2.Core.Multiplayer.NetClientGameService"=>"guest",
            _=>null
        };
        if(role is null)throw new SnapshotFailure("network-role");
        var state=TypedMemory.Required(manager,"State",true);
        TypedMemory.RequireClass(state,"MegaCrit.Sts2.Core.Runs.RunState");
        var writer=TypedMemory.Required(manager,"CombatReplayWriter",true);
        TypedMemory.RequireClass(writer,"MegaCrit.Sts2.Core.Multiplayer.Replay.CombatReplayWriter");
        var replay=TypedMemory.Required(writer,"_replay");
        TypedMemory.RequireClass(replay,"MegaCrit.Sts2.Core.Multiplayer.Replay.CombatReplay");
        if(replay.Address!=replayAddress||
          Slot.Member(replay,"version").Text(100)!="v0.115.0"||Slot.Member(replay,"gitCommit").Text(100)!="5b7e59a8")
            throw new SnapshotFailure("replay-identity");
        var checkpoint=TypedMemory.Required(replay,"serializableRun");
        if(!includeCheckpoint && checkpoint.Address!=expectedCheckpoint)throw new SnapshotFailure("checkpoint-address");
        if(Slot.Member(checkpoint,"StartTime",true).Long()!=time||
           !Slot.Member(checkpoint,"PreFinishedRoom",true).Reference().IsNull)
            throw new SnapshotFailure("checkpoint-room");
        int act=Slot.Member(checkpoint,"CurrentActIndex",true).Int();
        var (saved,count,_)=TypedMemory.List(TypedMemory.Required(checkpoint,"Players",true),4);
        var (live,liveCount,_)=TypedMemory.List(TypedMemory.Required(state,"_players"),4);
        if(count<2||count>4||liveCount!=count)throw new SnapshotFailure("roster-size");
        var roster=new List<string>();
        for(int i=0;i<count;i++){
            var player=Slot.At(saved,i).Object();
            TypedMemory.RequireClass(player,"MegaCrit.Sts2.Core.Saves.Runs.SerializablePlayer");
            roster.Add(Slot.Member(player,"NetId",true).ULong().ToString(CultureInfo.InvariantCulture));
        }
        int localSeat=roster.IndexOf(localId);
        if(localSeat<0||roster.Distinct().Count()!=count)throw new SnapshotFailure("local-id");
        var liveOrder=new List<int>();
        var liveAddresses=new List<string>();
        var metrics=new JsonObject?[count];
        for(int i=0;i<count;i++){
            var player=Slot.At(live,i).Object();
            TypedMemory.RequireClass(player,"MegaCrit.Sts2.Core.Entities.Players.Player");
            string id=Slot.Member(player,"NetId",true).ULong().ToString(CultureInfo.InvariantCulture);
            int seat=roster.IndexOf(id);
            if(seat<0||metrics[seat] is not null)throw new SnapshotFailure("roster-identity");
            liveOrder.Add(seat);
            liveAddresses.Add(player.Address.ToString(CultureInfo.InvariantCulture));
            var creature=TypedMemory.Required(player,"Creature",true);
            var pcs=TypedMemory.Required(player,"PlayerCombatState",true);
            int hp=Slot.Member(creature,"_currentHp").Int(),max=Slot.Member(creature,"_maxHp").Int(),
                block=Slot.Member(creature,"_block").Int(),energy=Slot.Member(pcs,"_energy").Int(),
                maxEnergy=Slot.Member(player,"MaxEnergy",true).Int(),stars=Slot.Member(pcs,"_stars").Int();
            if(hp<0||hp>max||max<0||block<0||energy<0||maxEnergy<0||stars<0)throw new SnapshotFailure("team-metrics");
            metrics[seat]=new JsonObject{["seat"]=seat,["currentHp"]=hp,["maxHp"]=max,["block"]=block,
              ["energy"]=energy,["maxEnergy"]=maxEnergy,["stars"]=stars};
        }
        var events=ReplayGraph.Events(TypedMemory.Required(replay,"events"),eventCount);
        uint first=Slot.Member(replay,"nextChecksumId").UInt();
        var (sumArray,sumCount,_)=TypedMemory.List(TypedMemory.Required(replay,"checksumData"),16384);
        var checksums=new JsonArray();
        for(int i=0;i<sumCount;i++){
            var data=Slot.Member(Slot.At(sumArray,i).Struct(),"checksumData").Struct();
            uint id=Slot.Member(data,"id").UInt(),checksum=Slot.Member(data,"checksum").UInt();
            if((ulong)first+(uint)i!=id)throw new SnapshotFailure("checksums");
            checksums.Add(new JsonObject{["id"]=id,["checksum"]=checksum});
        }
        // Both guests and hosts may read the game-authored immutable MCR
        // checkpoint directly; no stale disk save, no external state.
        JsonObject? graph=includeCheckpoint?new CheckpointGraph().Read(checkpoint):null;
        var proof=new JsonObject{["localId"]=localId,["saveOwner"]=role,["savedRoster"]=Strings(roster),
            ["localSeat"]=localSeat,["liveOrder"]=Ints(liveOrder),["replayToken"]=token,["eventCount"]=eventCount,
            ["checksums"]=checksums,["metrics"]=new JsonArray(metrics.Select(x=>(JsonNode)(x??throw new SnapshotFailure("metrics"))).ToArray())};
        var (choices,choiceCount,_)=TypedMemory.List(TypedMemory.Required(replay,"choiceIds"),4);
        var (rewards,rewardCount,_)=TypedMemory.List(TypedMemory.Required(replay,"rewardIds"),4);
        if(choiceCount>count||rewardCount!=count)throw new SnapshotFailure("choice-header");
        var choiceIds=new JsonArray();var rewardIds=new JsonArray();
        for(int i=0;i<choiceCount;i++)choiceIds.Add(Slot.At(choices,i).UInt());
        for(int i=0;i<rewardCount;i++){
          int reward=Slot.At(rewards,i).Int();
          if(reward<0)throw new SnapshotFailure("reward-header");
          rewardIds.Add(reward);
        }
        return new JsonObject{
            ["replayToken"]=token,["eventCount"]=eventCount,["version"]="v0.115.0",["commit"]="5b7e59a8",
            ["runStartTime"]=time,["actIndex"]=act,["playerCount"]=count,
            ["modelIdHash"]=Slot.Member(replay,"modelIdHash").UInt(),
            ["nextActionId"]=Slot.Member(replay,"nextActionId").UInt(),
            ["nextHookId"]=Slot.Member(replay,"nextHookId").UInt(),["nextChecksumId"]=first,
            ["choiceIds"]=choiceIds,["rewardIds"]=rewardIds,["checksumCount"]=sumCount,
            ["checkpointAddress"]=checkpoint.Address.ToString(CultureInfo.InvariantCulture),
            ["liveAddresses"]=Strings(liveAddresses),["checkpoint"]=graph,["events"]=events,["proof"]=proof
        };
    }
    private static JsonArray Strings(IEnumerable<string> values)=>new(values.Select(x=>(JsonNode?)JsonValue.Create(x)).ToArray());
    private static JsonArray Ints(IEnumerable<int> values)=>new(values.Select(x=>(JsonNode?)JsonValue.Create(x)).ToArray());
}
