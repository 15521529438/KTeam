// Only the voice strip makes an explicit choice. Dictation and calls keep
// their normal browser processing. Never open a display or loopback stream.
export async function openVoiceMicrophone(devices:Pick<MediaDevices,'getUserMedia'>,signal:AbortSignal,
 mode:'conversation'|'control',hearComputer?:boolean){
 signal.throwIfAborted();
 const echo=hearComputer===undefined?undefined:hearComputer===true?false:'all';
 const constraints:MediaTrackConstraints={
  channelCount:1,echoCancellation:echo===undefined?true:{exact:echo},
  // Keep a stable level across the pauses used to identify interruptions.
  noiseSuppression:true,autoGainControl:mode!=='control',
 };
 let audio:MediaStream;
 try{audio=await devices.getUserMedia({audio:constraints});}
 catch(error){
  signal.throwIfAborted();
  if(echo!==undefined&&error instanceof Error&&error.name==='OverconstrainedError')throw Error('voice_echo_unavailable');
  throw error;
 }
 const release=()=>audio.getTracks().forEach(track=>track.stop());
 try{
  signal.throwIfAborted();
  const tracks=audio.getAudioTracks();
  const track=tracks[0];
  if(tracks.length!==1||!track||track.readyState!=='live')throw Error('voice_recorder_unavailable');
  // A device may silently ignore an unrecognised constraint. An ordinary
  // boolean true can cancel the app's audio yet leave other apps audible.
  if(echo!==undefined&&track.getSettings().echoCancellation!==echo)throw Error('voice_echo_unavailable');
  return {audio,track,release};
 }catch(error){release();throw error;}
}
