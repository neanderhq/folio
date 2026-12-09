import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import {fixtureToken} from './support/auth-fixture';
import {tenantAuth} from '../server/managed-identity';
async function main(){
 const origin=process.env.NEANDER_TEMPLATE_UI_ORIGIN!,out=process.env.NEANDER_TEMPLATE_UI_EVIDENCE!;
 assert(process.env.FOLIO_TEST_PROVIDERS==='1'&&out&&['127.0.0.1','localhost'].includes(new URL(origin).hostname));mkdirSync(out,{recursive:true});
 const browser=await chromium.launch(),context=await browser.newContext(),page=await context.newPage(),email=`reset-ui-${randomUUID()}@example.test`,password='Fictional old1234!',next='Fictional new1234!',results:object[]=[],errors:string[]=[];
 page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);let uid='';
 const sizes=[{width:1440,height:900},{width:820,height:900},{width:375,height:812},{width:1280,height:600},{width:375,height:600}];
 const inspect=async(state:string)=>{for(const size of sizes){await page.setViewportSize(size);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();assert.deepEqual(axe.violations,[],state);for(const element of await page.getByRole('button').all()){const box=await element.boundingBox();assert(box&&box.height>=44&&box.width>=44)}const link=page.getByRole('link',{name:/Folio/});const box=await link.boundingBox();assert(box&&box.height>=44,'Account action return link must have an accessible target');await page.screenshot({path:join(out,`account-${state}-${size.width}x${size.height}.png`),fullPage:true,animations:'disabled'});results.push({state,viewport:size,axe_violations:axe.violations,axe_incomplete:axe.incomplete,return_target:box})}};
 try{
  const token=await fixtureToken(email,password,true);uid=(await tenantAuth().verifyIdToken(token)).uid;
  await page.goto(origin+'/auth/action');await page.getByRole('alert').filter({hasText:'This link is invalid'}).waitFor();await inspect('invalid');
  await page.goto(origin+'/auth/action?mode=verifyEmail&oobCode=fictional-invalid-code');await page.getByRole('button',{name:'Verify email',exact:true}).focus();await page.keyboard.press('Enter');await page.getByRole('alert').filter({hasText:'already used, or belongs to another environment'}).waitFor();await inspect('expired');
  const response=await context.request.post(origin+'/api/account-email',{headers:{origin},data:{purpose:'reset',email}});assert.equal(response.status(),200);
  const mailbox=await(await fetch(process.env.FOLIO_TEST_SES_ENDPOINT+'/messages')).json(),message=mailbox.filter((m:any)=>m.input.Destination.ToAddresses[0]===email).at(-1);assert(message);const action=message.input.Content.Simple.Body.Text.Data.match(/https?:\/\/[^\s]+/)[0];assert.equal(new URL(action).origin,origin);
  await page.goto(action);await page.getByLabel('New password',{exact:true}).waitFor();await inspect('reset-form');await page.getByLabel('New password',{exact:true}).fill(next);await page.getByLabel('Confirm new password',{exact:true}).fill('Fictional mismatch123!');await page.getByRole('button',{name:'Reset password',exact:true}).focus();await page.keyboard.press('Enter');await page.getByRole('alert').filter({hasText:'same password twice'}).waitFor();assert.equal(await page.getByLabel('New password',{exact:true}).inputValue(),next);await inspect('reset-validation');
  await page.getByLabel('Confirm new password',{exact:true}).fill(next);await page.getByRole('button',{name:'Reset password',exact:true}).focus();await page.keyboard.press('Enter');await page.getByRole('status').filter({hasText:'Your password has been reset'}).waitFor();assert.equal(new URL(page.url()).search,'','Successful action removes the code from page history');assert.equal((await context.request.get(origin+'/api/auth')).status(),401,'Email action must not establish a Folio session');await fixtureToken(email,next);await assert.rejects(fixtureToken(email,password));await inspect('reset-success');
  await page.goto(action);await page.getByLabel('New password',{exact:true}).fill(next);await page.getByLabel('Confirm new password',{exact:true}).fill(next);await page.getByRole('button',{name:'Reset password',exact:true}).click();await page.getByRole('alert').filter({hasText:'already used, or belongs to another environment'}).waitFor();await inspect('reset-used');
  assert.deepEqual(errors,[]);writeFileSync(join(out,'account-action-ui.json'),JSON.stringify({providers:'Official Auth emulator + scoped code fixture and actual SES fictional inbox, not hosted delivery',results,errors,checks:['Explicit reset from actual captured email; GET does not redeem','Password mismatch retains draft; keyboard correction persists new credential','Old password and consumed code denied; no Folio session granted','Five required viewport sizes; axe, touch target and long/error/recovery captures']},null,2));console.log('Account action UI passed: normal action states, explicit reset, mismatch/reuse recovery, new credential, no session grant, five viewport sizes, touch targets and axe.');
 }finally{if(uid)await tenantAuth().deleteUser(uid);await context.close();await browser.close()}
}
void main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1)});
