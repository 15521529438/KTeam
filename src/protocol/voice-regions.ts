export type Region={left:number;top:number;width:number;height:number};
export const maxVoiceRegions=4;
export const maxVoicePatchBytes=1024*1024;

export function intersect(a:Region,b:Region){
 return a.left<b.left+b.width&&b.left<a.left+a.width&&a.top<b.top+b.height&&b.top<a.top+a.height;
}

// Left-aligned lossless crops in original reading order, separated by four
// neutral rows. The offsets on this strip are never window coordinates.
export function stripLayout(regions:Region[]){
 let width=0,height=0;
 const rows=regions.map(region=>{
  if(height)height+=4;
  const y=height;
  width=Math.max(width,region.width);height+=region.height;
  return {region,y};
 });
 return {width,height,rows};
}
