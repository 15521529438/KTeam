import {z} from 'zod';

export const controlStepLimit=7;
export const dangerousVoiceControl=/(?:发送|传送|提交|發送|提交订单|购买|支付|付款|下单|转账|汇款|删除|移除|清空|卸载|安装|执行|运行|终端|授权|同意|允许|批准|密码|验证码|登录|登出|退出|发布|分享|公开|对外|共享|永久|自动续|隐身|可见范围|陌生人|隐私|导出|重置|恢复出厂|启动|上传|保存|关闭|签署|签名|确认|连接|同步|邀请|拨打|下载|订阅|权限|隐私|安全|凭据|账户|账号|密钥|银行卡|卡号|\b(?:public|privacy|profile|permission|delete|erase|remove|send|compose|share|post|submit|publish|save|close|quit|clear|export|upload|download|run|execute|install|uninstall|transfer|buy|pay|purchase|order|auth\w*|password|allow|approve|accept|grant|sign|reset|login|connect|confirm|invite|commit|deploy|access|permissions?)\b)/iu;
export const verifiedControlResult=(label:string)=>label.slice(0,195)+'，已核对窗口变化';
export const entryLabel=(name:string,text:string)=>'将「'+name+'」填写为「'+text+'」';
export const focusLabel=(name:string)=>'聚焦「'+(name||'文本框')+'」';
export const clickLabel=(name:string)=>'点击「'+name+'」';
export type PartialControlResult={verifiedSteps:number;issue:'protocol'|'provider'|'capture'};
const id=z.number().int().positive();
export const voiceControl=z.strictObject({
 id,panelLauncher:z.literal(true).optional(),role:z.string().min(1).max(56),label:z.string().max(160),value:z.string().max(160).optional(),
 actions:z.array(z.enum(['click','setText','scroll','focus'])).max(4).refine(list=>new Set(list).size===list.length)
});
export type VoiceControl=z.infer<typeof voiceControl>;

// IDs exist only in the current observation. No coordinates, key sequences,
// external destinations or raw automation commands can cross this boundary.
export const controlPlan=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('answer'),text:z.string().trim().min(1).max(2000)}),
 z.strictObject({action:z.literal('click'),id}),
 z.strictObject({action:z.literal('focus'),id}),
 z.strictObject({action:z.literal('setText'),id,text:z.string().min(1).max(500).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u).refine(value=>!!value.trim())}),
 z.strictObject({action:z.literal('scroll'),id,direction:z.enum(['up','down'])})
]);
export type ControlPlan=z.infer<typeof controlPlan>;
