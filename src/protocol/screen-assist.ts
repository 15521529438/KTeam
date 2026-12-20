/** Desktop callers only see opaque window references and approved preview bytes. */
export type AssistBox={x:number;y:number;w:number;h:number};
export type AssistAnswer={suggestion:string;tradeoff:string;draft:string;box?:AssistBox};
export type AssistText=Pick<AssistAnswer,'suggestion'|'tradeoff'|'draft'>;
type Target={roomId:string;botId:string};
type Current={assistId:string;expectedRevision:number};
export type AssistRequest=
 |{action:'cancelStart';windowId:string}
 |({action:'list'}&Target)
 |({action:'start';windowId:string}&Target)
 |({action:'mask';crop?:AssistBox;masks:AssistBox[]}&Current)
 |({action:'ask';question:string;context?:string;confirmed:true}&Current)
 |({action:'followup';question:string;previous:AssistText;confirmed:true}&Current)
 |({action:'interrupt'}&Current)
 |({action:'transcribe';expectedIntegrationRevision:string;audioBase64:string;confirmed:true}&Current)
 |({action:'liveStart';confirmed:true}&Current)
 |({action:'liveAsk';audioBase64:string}&Current)
 |({action:'extend'|'ocr'|'liveFrame'}&Current)
 |{action:'heartbeat'|'stop';assistId:string};
export type AssistPreferences={ok:true;revision:number;enabled:boolean;continuous:boolean;notes:boolean;localModel?:{enabled:boolean;modelId:string;vision?:boolean}};
export const assistLiveConfigReasons=['continuous_disabled','asr_missing','asr_remote','vision_missing','model_remote'] as const;
export type AssistLiveReason=typeof assistLiveConfigReasons[number]|'document_unverified'|'frame_edited';
export type AssistView={
 ok:true;notes?:boolean;liveAvailable?:boolean;transcript?:string;vision?:boolean;windows?:{id:string;label:string}[];model?:string;provider?:string;local?:boolean;
 liveReasons?:AssistLiveReason[];
 canWrite?:boolean;writeReason?:string;assistId?:string;revision?:number;idleUntil?:number;hardUntil?:number;
 preview?:{png:string;width:number;height:number;expiresAt:number};ocr?:string;answer?:AssistAnswer;
 imageSubmitted?:boolean;turnError?:'assist_model'|'assist_timeout';
};
const messages={
 voice_panel_busy:'麦克风已被占用。请先结束其他语音或窗口协作，也可以直接打字。',
 assist_unavailable:'当前设备无法使用窗口协作，请先检查电脑操作设置。',
 assist_unsupported:'该成员不能独立处理临时画面。请使用已配置模型的内置成员。',
 assist_opt_in:'请在设置 → 工具管理 → 电脑操作中开启窗口协作。',
 assist_disabled:'请检查电脑操作是否已开启，以及该成员是否有权使用。',
 assist_permission:'请检查屏幕录制与辅助功能权限，授权后重新选择窗口。',
 assist_busy:'已有窗口协作正在进行。请先结束原来的协作。',
 assist_invalid:'请检查选择范围和问题长度。',
 assist_changed:'窗口、成员或模型已变化。已停止协作，请重新选择。',
 assist_expired:'共享已结束，请重新选择窗口。',
 assist_stale:'预览已变化或过期，请重新选择窗口。',
 assist_sent:'本轮材料已提交。可以继续问文字，查看新画面请重新选窗。',
 assist_capture:'无法安全读取这个窗口。请重新选择，或手动提供文字。',
 assist_ocr:'未识别到可用文字。请重新选择或使用图像提问。',
 assist_model:'模型未能给出有效建议。请重新选择窗口或尝试仅发送文字。',
 assist_no_vision:'当前模型不能处理图片，请先选择仅发送识别文字。',
 assist_timeout:'等待回复超时，未自动重发。请重新选择窗口再试。',
 assist_cancelled:'已取消窗口协作。',
};
export function assistErrorMessage(error:unknown){
 const message=String(error instanceof Error?error.message:error);
 for(const [code,description] of Object.entries(messages))if(message.includes(code))return description;
 return messages.assist_unavailable;
}
