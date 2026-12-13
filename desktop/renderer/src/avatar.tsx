import {memo,useCallback,useEffect,useRef,useState} from 'react';
import {UserRound} from 'lucide-react';
import {botFamily,botAvatarSource,portraitAngle,workingBotAngle,type BotAngle,type BotAppearanceIdentity} from '../../../src/bot-appearance';
import {observeWorkingAvatar,registerGaze} from './avatar-motion';
import {useUserProfile} from './user-profile';
import './avatar-motion.css';

type AvatarProps=BotAppearanceIdentity&{human?:boolean;expressive?:boolean;front?:boolean;working?:boolean;pose?:BotAngle};
const resting={animated:false,step:0};
// Keep the usual image in place while the optional interactive artwork loads.
type FaceComponent=typeof import('./avatar-face').default;
let artwork:Promise<typeof import('./avatar-face')>|undefined;

function HumanAvatar(){
 const user=useUserProfile();
 return <span className="avatar human-avatar" role="img" aria-label={user.displayName+'的头像'}>
  {user.avatarDataUrl?<img src={user.avatarDataUrl} loading="lazy" decoding="async" alt="" draggable={false}/>:<UserRound size={18}/>}
 </span>;
}

function BotAvatar({name,id,description,isAssistant,front,working,pose}:AvatarProps){
 const identity={name,id,description,isAssistant},family=botFamily(identity);
 const base=pose??(front?'front':portraitAngle(identity)),owner=id||name;
 const target=useRef<HTMLSpanElement|null>(null);
 const [motion,setMotion]=useState(resting);
 const [Face,setFace]=useState<FaceComponent>();
 const attach=useCallback((element:HTMLSpanElement|null)=>{
  target.current=element;
  if(!element)return;
  let active=false;
  return registerGaze(element,aimed=>{
   active=aimed;
   if(!aimed){setFace(undefined);return;}
   artwork??=import('./avatar-face');
   void artwork.then(module=>{
    if(active&&element.isConnected)setFace(()=>module.default);
   },()=>{artwork=undefined;});
  });
 },[]);
 useEffect(()=>{
  // Reused rows start still until visibility is known for their new owner.
  if(motion!==resting)setMotion(resting);
  if(!working||!target.current)return;
  return observeWorkingAvatar(target.current,setMotion,owner.charCodeAt(owner.length-1)||0);
 },[working,owner]);
 const animated=working&&motion.animated;
 const angle=animated?workingBotAngle(base,motion.step,isAssistant||family==='k'):base;
 return <span ref={attach} className="avatar bot-avatar" role="img" aria-label={name+'的头像'+(working?'，正在工作':'')}
  data-family={family} data-angle={angle} data-working={working?'true':undefined} data-animated={animated?'true':undefined}>
  <img src={botAvatarSource(family,{angle,animated})} loading="lazy" decoding="async" alt="" draggable={false}/>
  {Face&&<Face family={family}/>}
 </span>;
}

export const Avatar=memo(function Avatar(props:AvatarProps){
 return props.human?<HumanAvatar/>:<BotAvatar {...props}/>;
});
