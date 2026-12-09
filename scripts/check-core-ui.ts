import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import {fixtureToken} from './support/auth-fixture';
async function main(){
 assert(process.env.FOLIO_TEST_PROVIDERS==='1'&&process.env.DATABASE_URL===process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL,'Use the isolated native fixtures and disposable database');
 const origin=process.env.NEANDER_TEMPLATE_UI_ORIGIN!,out=join(process.env.NEANDER_TEMPLATE_UI_EVIDENCE!,'core-audit');mkdirSync(out,{recursive:true});const browser=await chromium.launch(),context=await browser.newContext({viewport:{width:1440,height:900},timezoneId:'Asia/Kolkata'}),page=await context.newPage(),results:object[]=[],errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);
 const send=async(path:string,body:object,workspace='')=>{const r=await context.request.post(origin+path,{headers:{origin,'x-workspace-id':workspace},data:body});assert(r.ok(),await r.text());return r.json()};
 try{
  await send('/api/auth',{action:'session',idToken:await fixtureToken('visual-'+randomUUID()+'@example.test','Fictional audit1234!',true)});const created=await send('/api/auth',{action:'createWorkspace',name:'Cedar Visual Review',examples:true}),workspace=created.workspace.id;
  await send('/api/lists',{action:'create',name:'Cedar review list',objectType:'deal',visibility:'private'},workspace);await page.goto(origin+'/?workspace='+workspace);await page.getByRole('button',{name:'New company',exact:true}).waitFor();
  const nav=async(name:string)=>{const toggle=page.getByRole('button',{name:'Open navigation',exact:true});if(await toggle.isVisible()){await toggle.click();await page.getByRole('dialog',{name:'Navigation',exact:true}).getByRole('button',{name,exact:true}).click()}else await page.getByRole('button',{name,exact:true}).first().click()};
  const sizes=[{width:1440,height:900},{width:820,height:900},{width:375,height:812},{width:1280,height:600},{width:375,height:600}];
  for(const section of ['Home','Companies','People','Deals','Tasks','Reports','Fields','Lists','Notes','Trash']){
   await page.setViewportSize(sizes[0]);await nav(section==='Lists'?'All lists':section);if(['Companies','People','Deals'].includes(section))await page.getByRole('button',{name:'New '+(section==='Companies'?'company':section==='People'?'person':'deal'),exact:true}).first().waitFor();else await (section==='Home'?page.locator('.home-view h1'):page.getByRole('heading',{name:section==='Fields'?'Custom fields':section,exact:true}).first()).waitFor();await page.getByRole('status').filter({hasText:/Loading/}).waitFor({state:'hidden'}).catch(()=>{});
   for(const size of sizes){await page.setViewportSize(size);await page.evaluate(async()=>{await document.fonts.ready;await Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})))});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,section);const composition=await page.evaluate(()=>{
     const cards=[...document.querySelectorAll('.home-links>button,.sidebarfoot>button:last-child,.list-picker')].filter(e=>e.getBoundingClientRect().width).map(e=>({box:e.getBoundingClientRect().toJSON(),text:[...e.querySelectorAll('strong,small')].filter(n=>getComputedStyle(n).display!=='none').map(n=>n.getBoundingClientRect().toJSON())}));
     const marks=[...document.querySelectorAll('.brandmark')].filter(e=>e.getBoundingClientRect().width).map(e=>{const s=getComputedStyle(e);const [a,b]=[s.color,s.backgroundColor].map(color=>{const rgb=(color.match(/[\d.]+/g)||[]).slice(0,3).map(Number).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722});return {foreground:s.color,background:s.backgroundColor,contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)}});return {cards,marks};
    });for(const card of composition.cards)for(const text of card.text)assert(text.top>=card.box.top-1&&text.bottom<=card.box.bottom+1,'Home/account two-line content exceeds its button border');for(const mark of composition.marks)assert(mark.contrast>=4.5,'Short initial contrast requires explicit measurement, not an axe incomplete pass');
    const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();const file=section.toLowerCase()+'-'+size.width+'x'+size.height+'.png';await page.screenshot({path:join(out,file),fullPage:true,animations:'disabled'});results.push({section,viewport:size,file,composition,axe_violations:axe.violations,axe_incomplete:axe.incomplete});}
  }
  assert.deepEqual(errors,[]);assert.equal(results.filter((r:any)=>r.axe_violations.length).length,0,'See reviewed contrast/accessibility leads in results');console.log('Core visual audit:10 sections across5 sizes; no horizontal overflow or axe violations.');
 }finally{writeFileSync(join(out,'results.json'),JSON.stringify({results,errors,providers:'Official native emulator; fictional opt-in examples; not hosted acceptance'},null,2));await browser.close()}
}
void main().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
