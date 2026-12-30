/** Conservative application email HTML. Delivery, identity and retries remain
 * owned by the existing sender. Never use this to rewrite captured human mail. */
const escapeHtml=(value:string)=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
type Message={title:string;preview:string;paragraphs:string[];actionLabel:string;actionUrl:string;footer:string};
export function renderTransactionalEmail(message:Message){
 const url=new URL(message.actionUrl);if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw new TypeError('Email action requires an absolute HTTP(S) URL.');
 const e=escapeHtml;
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${e(message.title)} · Neander CRM</title><style>a:focus-visible{outline:3px solid #18181b;outline-offset:3px}</style></head>
<body style="margin:0;padding:0;background:#f4f4f5;color:#27272a;font-family:Arial,Helvetica,sans-serif">
<div aria-hidden="true" style="display:none;font-size:1px;line-height:1px;max-height:0;overflow:hidden;mso-hide:all">${e(message.preview)}</div>
<div role="main" aria-label="Neander CRM email"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;max-width:640px;border-collapse:separate;border-spacing:0;background:#ffffff;border:1px solid #e4e4e7;border-radius:10px;table-layout:fixed">
<tr><td style="padding:28px 24px 12px;color:#2563eb;font-size:23px;font-weight:700;line-height:30px">Neander CRM</td></tr>
<tr><td style="padding:12px 24px 0;overflow-wrap:anywhere;word-break:break-word"><h1 style="margin:0 0 20px;font-size:25px;line-height:34px;font-weight:700;color:#18181b">${e(message.title)}</h1>
${message.paragraphs.map(p=>`<p style="margin:0 0 18px;font-size:16px;line-height:26px;overflow-wrap:anywhere;word-break:break-word">${e(p)}</p>`).join('')}
<p style="margin:24px 0"><a href="${e(message.actionUrl)}" style="display:inline-block;box-sizing:border-box;min-height:44px;padding:12px 20px;background:#2563eb;color:#ffffff;border-radius:6px;font-size:16px;font-weight:700;line-height:20px;text-decoration:none;overflow-wrap:anywhere">${e(message.actionLabel)}</a></p>
<p style="margin:0 0 8px;font-size:14px;line-height:23px;color:#52525b">If the button does not work, open this link:</p>
<p style="margin:0 0 24px;font-size:14px;line-height:23px;overflow-wrap:anywhere;word-break:break-all"><a href="${e(message.actionUrl)}" style="color:#1d4ed8;text-decoration:underline;overflow-wrap:anywhere;word-break:break-all">${e(message.actionUrl)}</a></p></td></tr>
<tr><td style="padding:20px 24px 28px;border-top:1px solid #e4e4e7;color:#52525b;font-size:13px;line-height:22px;overflow-wrap:anywhere;word-break:break-word">${e(message.footer)}</td></tr>
</table></td></tr></table></div></body></html>`;
}
export function invitationMessage(input:{email:string;workspace:string;role:string;url:string}){
 const introduction=`You were invited to ${input.workspace} as ${input.role}.`,instructions=`Sign in with ${input.email}, verify your email, then explicitly accept:`,footer='This link expires in seven days. Ignore it if you did not expect an invitation. CRM records are shared within the company; personal captured email remains private.';
 return {subject:`Invitation to ${input.workspace} on Neander CRM`,text:`${introduction}\n\n${instructions}\n${input.url}\n\n${footer}`,html:renderTransactionalEmail({title:'Your workspace invitation',preview:`Join ${input.workspace} as ${input.role}. Your invitation expires in seven days.`,paragraphs:[introduction,instructions],actionLabel:'Review invitation',actionUrl:input.url,footer})};
}

export function accountMessage(purpose:'verify'|'reset',email:string,url:string){
 const title=purpose==='verify'?'Verify your email for Neander CRM':'Reset your Neander CRM password';
 const paragraphs=purpose==='verify'
  ? [`A Neander CRM account was created with ${email}.`,`Confirm this email address before creating or joining a company workspace.`]
  : [`We received a request to reset the Neander CRM password for ${email}.`,`Choose a new password using the secure link below. Your password stays unchanged until you complete the reset.`];
 const actionLabel=purpose==='verify'?'Verify email':'Reset password';
 const footer=purpose==='verify'
  ? 'If you did not create this account, ignore this email. Verification does not join a workspace automatically. If the link no longer works, request a new verification email in Neander CRM.'
  : 'If you did not request this reset, ignore this email. If the link has expired or was already used, request a new reset email in Neander CRM.';
 return {subject:title,text:`${title}\n\n${paragraphs.join('\n\n')}\n\n${actionLabel}:\n${url}\n\n${footer}`,html:renderTransactionalEmail({title,preview:paragraphs[1],paragraphs,actionLabel,actionUrl:url,footer})};
}
