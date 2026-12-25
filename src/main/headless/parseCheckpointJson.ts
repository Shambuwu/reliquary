/** Preserve original numeric tokens for game UInt64 fields even in Electron
 * versions without JSON.parse's reviver source argument. Only the exact
 * original token becomes a string. Quoted ID/RNG words are not numbers.
 * Unmodified bytes continue to be sent to the game deserializer.
 */
export function parseCheckpointJson(source: string): any {
  const numberToken=/-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y
  let out = '', i = 0, pendingKey: string | null = null, property: string | null = null
  const strict = (name:string|null) => name==='net_id'||(name!==null&&/^s[0-3]$/.test(name))
  const numeric = (name:string|null) => strict(name)||name==='seed'
  while(i<source.length){
    const c=source[i]!
    if(c==='"'){
      const start=i++
      while(i<source.length){
        if(source[i]==='\\'){i+=2;continue}
        if(source[i++]==='"')break
      }
      const token=source.slice(start,i)
      const decoded=JSON.parse(token) as string
      if(property!==null){
        out+=strict(property)?'null':token
        property=null;pendingKey=null
      }else{
        out+=token;pendingKey=decoded
      }
      continue
    }
    if(c===':'){
      property=pendingKey;pendingKey=null;out+=c;i++;continue
    }
    if(/\s/.test(c)){out+=c;i++;continue}
    if(c==='-'||/[0-9]/.test(c)){
      numberToken.lastIndex=i
      const match=numberToken.exec(source)
      if(!match)throw new Error('Invalid JSON number')
      const token=match[0]
      out+=numeric(property)?JSON.stringify(token):token
      i+=token.length;property=null;pendingKey=null;continue
    }
    property=null;pendingKey=null;out+=c;i++
  }
  return JSON.parse(out)
}
