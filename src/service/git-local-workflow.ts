/** Local changes can reuse a human routine grant, never a read permission. */
export function localGitWorkflow(verb:string,args:string[]):boolean{
 const ref=(value:string)=>!!value&&!value.startsWith('-')&&!value.startsWith('/')&&!value.includes('..')&&!/[\s\\~^:?*\[\]@{}]/.test(value);
 if(verb==='checkout')return args.length>=2&&args.length<=3&&args[0]==='-b'&&args.slice(1).every(ref);
 if(verb==='switch')return args.length===1&&ref(args[0]!)||
  args.length>=2&&args.length<=3&&(args[0]==='-c'||args[0]==='--create')&&args.slice(1).every(ref);
 if(verb==='stash'&&args[0]==='push'){
  const rest=args.slice(1);
  if(rest[0]==='-u'||rest[0]==='--include-untracked')rest.shift();
  return !rest.length||rest.length===2&&['-m','--message'].includes(rest[0]!)&&/^[^-\x00-\x1f][^\x00-\x1f]{0,255}$/.test(rest[1]!);
 }
 if(verb==='merge'){const refs=args.filter(value=>!value.startsWith('-'));return refs.length===1&&refs.every(ref)&&args.every(value=>ref(value)||['--no-edit','--ff','--ff-only','--no-ff','--no-commit','--squash'].includes(value));}
 return false;
}
