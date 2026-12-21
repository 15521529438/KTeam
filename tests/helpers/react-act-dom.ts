import {act,type ReactElement} from 'react';
import {createRoot,type Root} from 'react-dom/client';

type HostNode={
 nodeType:number;nodeName:string;localName?:string;childNodes:HostNode[];parentNode:HostNode|null;
 textContent:string;attributes:Record<string,string>;onclick?:(event:object)=>void;
 [key:string]:unknown;
};

function markup(node:HostNode):string{
 if(node.nodeType===3)return String(node.textContent??'');
 if(node.nodeType!==1)return node.childNodes.map(markup).join('');
 const attrs=Object.entries(node.attributes).map(([key,value])=>` ${key}="${value}"`).join('');
 return `<${node.localName}${attrs}>${node.childNodes.map(markup).join('')}</${node.localName}>`;
}

function findClickable(node:HostNode,label:string):HostNode|undefined{
 if((node.localName==='button'||node.localName==='a'&&node.attributes.href)&&String(node.attributes['aria-label']??node.textContent??'').includes(label))return node;
 for(const child of node.childNodes){const found=findClickable(child,label);if(found)return found;}
}

/** A tiny document, enough for React to mount a card and deliver one click. */
export async function withClickDom(run:(dom:{mount:(element:ReactElement)=>Promise<void>;click:(label:string)=>Promise<void>;markup:()=>string})=>Promise<void>){
 class Node{
  nodeType:number;nodeName:string;childNodes:any[]=[];parentNode:any=null;style={setProperty(){},cssText:''};attributes:Record<string,string>={};ownerDocument:any=null;
  constructor(type:number,name:string){this.nodeType=type;this.nodeName=name;}
  get firstChild(){return this.childNodes[0]??null}
  get lastChild(){return this.childNodes.at(-1)??null}
  get nextSibling(){const index=this.parentNode?.childNodes.indexOf(this)??-1;return this.parentNode?.childNodes[index+1]??null}
  get previousSibling(){const index=this.parentNode?.childNodes.indexOf(this)??-1;return index>0?this.parentNode.childNodes[index-1]:null}
  get textContent(){return this.nodeType===3?(this as {data?:string}).data??'':this.childNodes.map((child:any)=>child.textContent??'').join('')}
  set textContent(value:string){for(const child of this.childNodes)child.parentNode=null;this.childNodes=[];if(value)this.appendChild(this.ownerDocument.createTextNode(String(value)));}
  appendChild(child:any){if(child.parentNode)child.parentNode.removeChild(child);child.parentNode=this;this.childNodes.push(child);return child;}
  removeChild(child:any){const index=this.childNodes.indexOf(child);if(index<0)throw Error('missing child');this.childNodes.splice(index,1);child.parentNode=null;return child;}
  insertBefore(child:any,ref:any){if(!ref)return this.appendChild(child);if(child.parentNode)child.parentNode.removeChild(child);child.parentNode=this;const index=this.childNodes.indexOf(ref);this.childNodes.splice(index<0?this.childNodes.length:index,0,child);return child;}
  setAttribute(key:string,value:string){this.attributes[key]=String(value);}
  getAttribute(key:string){return Object.prototype.hasOwnProperty.call(this.attributes,key)?this.attributes[key]:null}
  removeAttribute(key:string){delete this.attributes[key];}
  hasAttribute(key:string){return Object.prototype.hasOwnProperty.call(this.attributes,key);}
  addEventListener(){}
  removeEventListener(){}
  contains(other:any){let current=other;while(current){if(current===this)return true;current=current.parentNode;}return false;}
  focus(){}
  blur(){}
 }
 class Element extends Node{localName:string;namespaceURI:string;tagName:string;constructor(name:string){super(1,name.toUpperCase());this.localName=name;this.namespaceURI='http://www.w3.org/1999/xhtml';this.tagName=name.toUpperCase();}}
 class TextNode extends Node{data:string;constructor(data:string){super(3,'#text');this.data=String(data);}get textContent(){return this.data}set textContent(value:string){this.data=String(value);}get nodeValue(){return this.data}set nodeValue(value:string){this.data=String(value);}}
 class DocumentNode extends Node{
  activeElement:any=null;documentElement:any;body:any;head:any;defaultView:any;
  constructor(){super(9,'#document');}
  createElement(name:string){const element=new Element(name);element.ownerDocument=this;return element;}
  createElementNS(_namespace:string,name:string){return this.createElement(name);}
  createTextNode(data:string){const node=new TextNode(data);node.ownerDocument=this;return node;}
  createComment(data:string){const node=new Node(8,'#comment');(node as {data?:string}).data=data;node.ownerDocument=this;return node;}
 }
 class HTMLIFrameElement{}
 const document=new DocumentNode();
 document.documentElement=document.createElement('html');
 document.appendChild(document.documentElement);
 document.head=document.createElement('head');
 document.body=document.createElement('body');
 document.documentElement.appendChild(document.head);
 document.documentElement.appendChild(document.body);
 document.activeElement=document.body;
 const previousWindow=(globalThis as {window?:unknown}).window;
 const previousDocument=(globalThis as {document?:unknown}).document;
 const window={
  document,kteam:{},event:undefined,HTMLIFrameElement,HTMLElement:Element,Element,Node,Text:TextNode,
  getSelection:()=>null,getComputedStyle:()=>({getPropertyValue:()=>''}),
  requestAnimationFrame:(fn:Function)=>setTimeout(()=>fn(Date.now()),0),cancelAnimationFrame:(id:number)=>clearTimeout(id),
  setTimeout,clearTimeout,queueMicrotask,dispatchEvent:()=>true,addEventListener(){},removeEventListener(){},
 };
 document.defaultView=window;
 (globalThis as {window?:unknown}).window=window;
 (globalThis as {document?:unknown}).document=document;
 (globalThis as {HTMLIFrameElement?:unknown}).HTMLIFrameElement=HTMLIFrameElement;
 (globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
 let root:Root|undefined;
 const unmount=async()=>{if(!root)return;const current=root;root=undefined;await act(async()=>{current.unmount();});};
 try{
  await run({
   async mount(element){await unmount();root=createRoot(document.body as never);await act(async()=>{root!.render(element);});},
   async click(label){
    const button=findClickable(document.body as HostNode,label);
    if(!button)throw Error('missing clickable element '+label);
    const key=Object.keys(button).find(name=>name.startsWith('__reactProps'));
    const props=key?button[key] as {onClick?:(event:object)=>void}:undefined;
    if(!props?.onClick)throw Error('missing click '+label);
    await act(async()=>{props.onClick?.({preventDefault(){},stopPropagation(){},target:button,currentTarget:button,nativeEvent:{},bubbles:true,type:'click',isDefaultPrevented:()=>false,isPropagationStopped:()=>false,persist(){}});});
   },
   markup:()=>markup(document.body as HostNode),
  });
 }finally{
  await unmount();
  if(previousWindow===undefined)delete (globalThis as {window?:unknown}).window;else (globalThis as {window?:unknown}).window=previousWindow;
  if(previousDocument===undefined)delete (globalThis as {document?:unknown}).document;else (globalThis as {document?:unknown}).document=previousDocument;
 }
}
