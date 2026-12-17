// Window video is one bounded, independently decodable access unit.
// Only the local hardware encoder's four-byte Annex B framing is accepted.
export const maxVideoBytes=4*1024*1024;
const marker=Buffer.from([0,0,1]);
export function isWindowVideo(packet:Buffer):boolean{
 if(!Buffer.isBuffer(packet)||packet.length<18||packet.length>maxVideoBytes)return false;
 let count=0,start=0;
 while(start<packet.length){
  if(++count>64||start+6>packet.length||packet.readUInt32BE(start)!==1)return false;
  const h=packet[start+4]!,expected=count===1?7:count===2?8:5;
  if((h&0x80)!==0||(h&0x60)===0||(h&31)!==expected)return false;
  const index=packet.indexOf(marker,start+5);
  if(index!==-1&&packet[index-1]!==0)return false;
  const end=index===-1?packet.length:index-1;
  if(end-start<6||(count<=2&&end-start>4100))return false;
  start=end;
 }
 return count>=3;
}
