import {createElement,type ReactNode} from 'react';

function host(props:Record<string,unknown>){
 const {accessibilityLabel,accessibilityRole,selectable,testID,...rest}=props;
 void accessibilityRole;
 return {...rest,...(accessibilityLabel?{'aria-label':accessibilityLabel}:{}),...(testID?{'data-testid':testID}:{}),...(selectable?{'data-selectable':'true'}:{})};
}

export function View({children,...props}:{children?:ReactNode}){
 return createElement('div',host(props),children);
}
export function Text({children,...props}:{children?:ReactNode}){
 return createElement('span',host(props),children);
}
export function Pressable({children,onPress,accessibilityState,...props}:{children?:ReactNode;onPress?:()=>void;accessibilityState?:{expanded?:boolean}}){
 return createElement('button',{type:'button',onClick:onPress,'aria-expanded':accessibilityState?.expanded,...host(props)},children);
}
export const Platform={OS:'ios'};
