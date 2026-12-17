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
 private history:number[]=[];
 constructor(public floor:number,private reference=0,private rejected=0){}
 // A very short candidate can end before the first post-onset sample.
 get onsetLevel(){return Math.max(0,...this.recent.map(f=>f.pitch?f.level:0));}
 push(frame:Int16Array){
  let sum=0,energy=0;
  for(const sample of frame){sum+=sample;energy+=sample*sample;}
  const mean=sum/frame.length,level=Math.sqrt(Math.max(0,energy/frame.length-mean*mean));
  // Reject distant sound relative to the last phrase. Bound the reference
  // so a loud first phrase doesn't prevent a much softer correction.
  // A sustained background can itself be periodic. Estimate its quiet
  // level over half a second without storing any microphone samples.
  this.history.push(level);
  if(this.history.length>25)this.history.shift();
  const ambient=this.history.length===25?[...this.history].sort((a,b)=>a-b)[6]!:0;
  const limit=Math.max(240,this.rejected,this.floor*1.8,ambient*2,Math.min(640,this.reference*.21));
  const pitch=level>limit?period(frame,mean):0;
  // Learn rising non-speech noise too. Bound each increase so a consonant
  // before a quiet correction cannot raise the floor to the speaker's level.
  if(!pitch)this.floor+=.1*(Math.min(level,Math.max(120,this.floor*2))-this.floor);
  let change=0;
  if(pitch)for(let i=1;i<frame.length;i++)change+=(frame[i]!-frame[i-1]!)**2;
  const slope=pitch?Math.sqrt(change/frame.length)/level:0;
  this.recent.push({level,pitch,slope});
  if(this.recent.length>8)this.recent.shift();
  if(!pitch)return false;
  // Require several voiced frames and articulation. A stationary hum or a
  // pure tone has a stable period and envelope even when it is very loud.
  const voiced=this.recent.filter(f=>f.pitch);
  if(voiced.length<4)return false;
  const lowest=Math.min(...voiced.map(f=>f.pitch));
  // The strongest correlation peak can be a multiple of the actual lag.
  const periods=voiced.map(f=>f.pitch>lowest*1.75?f.pitch/2:f.pitch);
  const levels=voiced.map(f=>f.level);
  const slopes=voiced.map(f=>f.slope);
  const highBand=voiced.map(f=>f.slope*f.level);
  // A tap can ring for several frames. Reject a decaying tail, a low
  // rumble, and unrelated pitches that don't form a continuous syllable.
  const decaying=levels.slice(1).every((v,i)=>v<levels[i]!*.98);
  if(Math.max(...highBand)<24||Math.min(...slopes)>.48)return false;
  const related=periods.slice(1).filter((v,i)=>Math.max(v,periods[i]!)<=Math.min(v,periods[i]!)*1.2);
  if(related.length<2)return false;
  const pitchRatio=Math.max(...periods)/Math.min(...periods);
  const slopeRatio=Math.max(...slopes)/Math.min(...slopes);
  const levelRatio=Math.max(...levels)/Math.min(...levels);
  if(pitchRatio<1.04||decaying&&pitchRatio<1.25)return false;
  if(pitchRatio>1.19&&pitchRatio<1.75)return true;
  return pitchRatio>1.11&&pitchRatio<1.75&&(levelRatio>1.12||slopeRatio>1.2)||
    slopeRatio>1.35&&Math.max(...highBand)>Math.min(...highBand)*1.25&&
    (pitchRatio>1.05||levelRatio>1.55);
 }
}
