import {useState} from "react";
import {Pressable, Text, View} from "react-native";
import {mailApprovalCopy, mailApprovalFront, mailApprovalVisibleBody} from "../../src/protocol/mail-approval-front";

/** Pending-send content on the approval card. Technical details stay separate. */
export function MailApprovalFront({toolName, display, colors}: {
  toolName: string;
  display: unknown;
  colors: {text: string; muted: string};
}) {
  const mail = mailApprovalFront(toolName, display);
  const [open, setOpen] = useState(false);
  if (!mail) return null;
  const full = open || !mail.expandable;
  return <View accessibilityLabel="待发送邮件">
    <Text style={{color: colors.muted, marginTop: 8}}>{mailApprovalCopy.recipients}</Text>
    {mail.recipients.map((address, index) => <Text key={index} selectable style={{color: colors.text}}>{address}</Text>)}
    {mail.recipientSource === "reply-to" && mail.originalFrom ? <>
      <Text style={{color: colors.muted, marginTop: 8}}>{mailApprovalCopy.recipientSource}</Text>
      <Text selectable style={{color: colors.text}}>{mailApprovalCopy.replyTo}</Text>
      <Text style={{color: colors.muted, marginTop: 8}}>{mailApprovalCopy.originalFrom}</Text>
      <Text selectable style={{color: colors.text}}>{mail.originalFrom}</Text>
    </> : null}
    <Text style={{color: colors.muted, marginTop: 8}}>{mailApprovalCopy.subject}</Text>
    <Text selectable style={{color: colors.text}}>{mail.subject}</Text>
    <Text style={{color: colors.muted, marginTop: 8}}>{mailApprovalCopy.body}</Text>
    <Text selectable testID={full ? "mail-body-full" : "mail-body-preview"} style={{color: colors.text}}>{mailApprovalVisibleBody(mail, open)}{full ? "" : "…"}</Text>
    {mail.expandable && <Pressable accessibilityRole="button" accessibilityState={{expanded: open}} onPress={() => setOpen(value => !value)}>
      <Text style={{color: colors.text}}>{open ? mailApprovalCopy.collapse : mailApprovalCopy.expand}</Text>
    </Pressable>}
  </View>;
}
