// 20 ms of mono PCM at 16 kHz. A vowel repeats at its pitch period. Compare
// overlapping energy, so a louder microphone or an isolated tap isn't evidence
// of speech. Decimate by two for the lag search. No PCM leaves this frame.
function period(frame:Int16Array,mean:number){
 let best=.55,pitch=0,previous=1,rising=false;
 // Accept periods of 32–210 samples (500–76 Hz). Prefer the first strong peak to
 // its nearly equal multiples, which would look like a change of pitch.
 for(let lag=8;lag<=212;lag+=2){
  let product=0,power=0;
  for(let i=lag;i<frame.length;i+=2){
   const a=(frame[i]!+frame[i+1]!)*.5-mean,b=(frame[i-lag]!+frame[i-lag+1]!)*.5-mean;
   product+=a*b;power+=a*a+b*b;
  }
  const correlation=power?2*product/power:0;
  if(rising&&previous>correlation&&previous>best){
   best=previous+.09;
   pitch=lag-2;
  }
  rising=correlation>=previous;previous=correlation;
 }
 return pitch>=32?pitch:0;
}

type Evidence={level:number;pitch:number;slope:number};
export class SpokenInterruption{
 private recent:Evidence[]=[];
 constructor(public floor:number){}
 push(frame:Int16Array){
  let sum=0,energy=0;
  for(const sample of frame){sum+=sample;energy+=sample*sample;}
  const mean=sum/frame.length,level=Math.sqrt(Math.max(0,energy/frame.length-mean*mean));
  const pitch=level>Math.max(120,this.floor*1.8)?period(frame,mean):0;
  // Learn rising non-speech noise too. Bound each increase so a consonant
  // before a quiet correction cannot raise the floor to the speaker's level.
  if(!pitch)this.floor+=.1*(Math.min(level,Math.max(120,this.floor*2))-this.floor);
  let change=0;
  if(pitch)for(let i=1;i<frame.length;i++)change+=(frame[i]!-frame[i-1]!)**2;
  const slope=pitch?Math.sqrt(change/frame.length)/level:0;
  this.recent.push({level,pitch,slope});
  if(this.recent.length>7)this.recent.shift();
  if(!pitch)return false;
  // Require several voiced frames and articulation. A stationary hum or a
  // pure tone has a stable period and envelope even when it is very loud.
  const voiced=this.recent.filter(f=>f.pitch);
  if(voiced.length<4)return false;
  const periods=voiced.map(f=>f.pitch),levels=voiced.map(f=>f.level);
  const slopes=voiced.map(f=>f.slope);
  const highBand=voiced.map(f=>f.slope*f.level);
  return Math.max(...periods)>Math.min(...periods)*1.1||
    (Math.max(...slopes)>Math.min(...slopes)*1.35||Math.max(...levels)>Math.min(...levels)*1.5)&&
    Math.max(...highBand)>Math.min(...highBand)*1.25;
 }
}
