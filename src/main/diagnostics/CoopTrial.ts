export type TrialMode='baseline'|'capture'|'root'
const phases=new Set(['poll','snapshot-enter','snapshot-start','snapshot-return','clr-ready','graph-complete','snapshot-dispose','host-start','host-end','loop-delay','rss','cpu','stop','timeout','freeze'])
export class CoopTrial {
  locked=false
  mode:TrialMode|null=null
  generation=0
  rootUsed=false
  private start=0
  private rows:{phase:string;t:number;value:number}[]=[]
  begin(mode:TrialMode,now:number){this.locked=true;this.mode=mode;this.generation++;this.rootUsed=false;this.start=now;this.rows=[]}
  record(phase:string,value:number,now:number){
    if(this.mode&&phases.has(phase)&&Number.isFinite(value)&&value>=0&&this.rows.length<2048)
      this.rows.push({phase,t:Math.round(Math.max(0,now-this.start)),value:Math.round(value*100)/100})
  }
  stop(reason:'stop'|'timeout'|'freeze',now:number){
    this.record(reason,0,now)
    const result={version:'0.10.128',mode:this.mode,rows:this.rows}
    this.mode=null;this.generation++;return result
  }
  claimRoot(){if(this.mode!=='root'||this.rootUsed)return false;this.rootUsed=true;return true}
}
