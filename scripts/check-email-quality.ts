import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync,writeFileSync,readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { sendInvitation,sendAccountEmail } from '../server/invitation-email';
import { invitationMessage } from '../server/email-template';
import { startEmailFixture } from './support/native-fixtures';
async function main(){
 const fixture=await startEmailFixture(),out=process.env.NEANDER_TEMPLATE_UI_EVIDENCE?join(process.env.NEANDER_TEMPLATE_UI_EVIDENCE,'email-quality'):undefined;
 if(out)mkdirSync(out,{recursive:true});
 Object.assign(process.env,{FOLIO_TEST_PROVIDERS:'1',FOLIO_APP_URL:'http://127.0.0.1:3468',FOLIO_TEST_SES_ENDPOINT:fixture.url,AWS_REGION:'us-east-1',AWS_SES_CONFIGURATION_SET:'folio-fictional',NEANDER_EMAIL_FROM:'Folio <invite@fictional.example.test>'});
 const browser=await chromium.launch(),context=await browser.newContext(),page=await context.newPage();
 await context.route('**/*',route=>route.request().resourceType()==='image'?route.abort():route.continue());
 const errors:string[]=[],checks:string[]=[],renders:object[]=[],inputs=[
  {workspace:'Cedar Horizon Studio',role:'Member'},
  {workspace:'Élan <Studio> & "Cedar" — company',role:'Viewer'},
  {workspace:'Élan <img src=x onerror=window.injected=true> & '+'A'.repeat(60),role:'Admin'},
 ];page.on('pageerror',e=>errors.push(e.message));
 try{
  for(const [index,input]of inputs.entries()){
   const email='mira.quality@example.test',url='http://127.0.0.1:3468/?invite=fictional-'+index+'-token&review=1';
   const messageId=await sendInvitation({...input,email,url});assert.equal(messageId,fixture.state.messages.at(-1)!.MessageId);
   const payload=fixture.state.messages.at(-1)!.input,message=payload.Content.Simple,html=message.Body.Html?.Data,text=message.Body.Text?.Data;
   assert.equal(payload.FromEmailAddress,'Folio <invite@fictional.example.test>');assert.equal(payload.ConfigurationSetName,'folio-fictional');assert.deepEqual(payload.Destination.ToAddresses,[email]);
   assert.equal(message.Subject.Data,'Invitation to '+input.workspace+' on Neander CRM');assert.equal(message.Body.Html.Charset,'UTF-8');assert.equal(message.Body.Text.Charset,'UTF-8');assert(html&&text);
   // This is the existing shipped text, independent of the new HTML renderer.
   assert.equal(text,'You were invited to '+input.workspace+' as '+input.role+'.\n\nSign in with '+email+', verify your email, then explicitly accept:\n'+url+'\n\nThis link expires in seven days. Ignore it if you did not expect an invitation. CRM records are shared within the company; personal captured email remains private.');
   if(out){writeFileSync(join(out,'invitation-'+index+'.json'),JSON.stringify(payload,null,2)+'\n');writeFileSync(join(out,'invitation-'+index+'.html'),html);}
   for(const width of [640,375]){
    await page.setViewportSize({width,height:812});await page.setContent(html);await page.evaluate(()=>document.fonts.ready);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'Email overflows message width');
    assert.equal(await page.locator('img,script,iframe,link[rel="stylesheet"]').count(),0,'Essential email must not depend on external assets or execute input');
    assert.equal(await page.evaluate(()=>Reflect.get(window,'injected')),undefined);
    const body=await page.locator('body').innerText();assert(body.includes(input.workspace)&&body.includes('as '+input.role)&&body.includes(email));assert(body.includes('seven days')&&body.includes('personal captured email remains private'));
    const action=page.getByRole('link',{name:'Review invitation',exact:true});assert.equal(await action.getAttribute('href'),url);const links=await page.locator('a').evaluateAll(nodes=>nodes.map(n=>(n as HTMLAnchorElement).href));assert.deepEqual(links,[url,url]);
    const box=await action.boundingBox();assert(box&&box.height>=44&&box.width>=44);await page.keyboard.press('Tab');assert.equal(await action.evaluate(e=>e===document.activeElement),true);const focus=await action.evaluate(e=>({style:getComputedStyle(e).outlineStyle,width:parseFloat(getComputedStyle(e).outlineWidth)}));assert(focus.style!=='none'&&focus.width>=2);await page.keyboard.press('Tab');assert.equal(await page.locator('a').nth(1).evaluate(e=>e===document.activeElement),true);
    const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();assert.deepEqual(axe.violations,[],'Email has an in-scope accessibility violation');
    if(out){await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:join(out,'invitation-'+index+'-'+width+'.png'),fullPage:true,animations:'disabled'});}
    renders.push({case:index,width,height:812,images:'disabled',keyboard:'CTA then fallback link; visible focus',action_box:box,axe_violations:axe.violations,axe_incomplete:axe.incomplete});
   }
  }
  for(const purpose of ['verify','reset'] as const)for(const email of ['mira.quality@example.test','équipe+'+'long'.repeat(20)+'@example.test']){
   const url='http://127.0.0.1:3468/auth/action?mode='+(purpose==='verify'?'verifyEmail':'resetPassword')+'&oobCode=fictional-code&invite=fictional-intent';
   await sendAccountEmail(purpose,email,url);const payload=fixture.state.messages.at(-1)!.input,content=payload.Content.Simple,html=content.Body.Html.Data,text=content.Body.Text.Data;
   assert.deepEqual(payload.Destination.ToAddresses,[email]);assert.equal(content.Subject.Data,purpose==='verify'?'Verify your email for Folio':'Reset your Folio password');assert(text.includes(email)&&text.includes(url)&&text.includes('ignore this email'));assert(!text.includes('Neander Staging'));
   const actionLabel=purpose==='verify'?'Verify email':'Reset password';
   for(const width of [640,375]){
    await page.setViewportSize({width,height:812});await page.setContent(html);await page.evaluate(()=>document.fonts.ready);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);assert.equal(await page.locator('img,script,iframe,link[rel="stylesheet"]').count(),0);
    assert((await page.locator('body').innerText()).includes(email));assert.deepEqual(await page.locator('a').evaluateAll(nodes=>nodes.map(n=>(n as HTMLAnchorElement).href)),[url,url]);const action=page.getByRole('link',{name:actionLabel,exact:true}),box=await action.boundingBox();assert(box&&box.height>=44&&box.width>=44);await page.keyboard.press('Tab');assert.equal(await action.evaluate(e=>e===document.activeElement),true);const outline=await action.evaluate(e=>getComputedStyle(e).outlineStyle);assert.notEqual(outline,'none');await page.keyboard.press('Tab');assert.equal(await page.locator('a').nth(1).evaluate(e=>e===document.activeElement),true);
    const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();assert.deepEqual(axe.violations,[]);const name=purpose+'-'+(email.startsWith('mira')?'normal':'long-unicode');if(out)await page.screenshot({path:join(out,name+'-'+width+'.png'),fullPage:true,animations:'disabled'});renders.push({kind:purpose,case:name,width,images:'disabled',keyboard:'CTA and fallback with visible focus',action_box:box,axe_violations:axe.violations,axe_incomplete:axe.incomplete});
   }
   if(out){const name=purpose+'-'+(email.startsWith('mira')?'normal':'long-unicode');writeFileSync(join(out,name+'.json'),JSON.stringify(payload,null,2));writeFileSync(join(out,name+'.html'),html);}
  }
  const before=fixture.state.messages.length;fixture.state.mode='reject';await assert.rejects(sendInvitation({email:'mira.quality@example.test',workspace:'Cedar',role:'Member',url:'http://127.0.0.1:3468/?invite=fictional-reject'}));assert.equal(fixture.state.messages.length,before);
  fixture.state.mode='uncertain';await assert.rejects(sendInvitation({email:'mira.quality@example.test',workspace:'Cedar',role:'Member',url:'http://127.0.0.1:3468/?invite=fictional-uncertain'}));assert.equal(fixture.state.messages.length,before+1,'Uncertain native send must not retry');
  assert.throws(()=>invitationMessage({email:'mira.quality@example.test',workspace:'Cedar',role:'Member',url:'javascript:window.injected=true'}),/absolute HTTP/);
  assert.deepEqual(errors,[]);checks.push('Actual native SES SDK envelope, UTF-8 subject, HTML and unchanged shipped plain text','Unicode/long/HTML-like values escaped in actual payload render; intended action/fallback URLs equivalent','640px and375px with images disabled, no page overflow,44px CTA and keyboard focus','WCAG2 A/AA and2.1/2.2 AA scans; incomplete results retained for review','Rejected/uncertain provider sends preserved; exactly one uncertain send, no automatic retry');
  const source=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),status=execFileSync('git',['status','--porcelain'],{encoding:'utf8'}),diff=execFileSync('git',['diff','HEAD'],{encoding:'utf8'});const newFiles=['server/email-template.ts','scripts/check-email-quality.ts'].map(p=>({path:p,sha256:createHash('sha256').update(readFileSync(p)).digest('hex')}));
  if(out)writeFileSync(join(out,'results.json'),JSON.stringify({source_commit:source,source_dirty:!!status,dirty_paths:status.split('\n').filter(Boolean),diff_sha256:createHash('sha256').update(diff).digest('hex'),source_files:newFiles,checks,renders,errors,limits:['Actual SES SDK to fictional protocol inbox, not hosted delivery','Browser HTML renders, not real email-client certification','Actual sender covered for invitation, verification/resend and password reset; no real hosted inbox delivery established by this fixture']},null,2)+'\n');
  console.log('Native invitation/verification/reset email quality passed: HTML/plain text, escaped long/Unicode content,640/375px, keyboard/44px CTA, axe and unchanged provider failure semantics.');
 }finally{await browser.close();await new Promise<void>(r=>fixture.server.close(()=>r()))}
}
void main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1)});
