import { DEFAULT_PIPELINE, stageOutcome, type Pipeline } from '../shared/pipelines';

export type ReportDeal = { id: number; name: string; stage: string; currency: string; valueCents: number; wonClosedAt: Date | null };
export type ReportTask = { id: number; title: string; targetType: string; targetId: number; dueDate: string | null; done: boolean };

export function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const get = (type: string) => parts.find(p => p.type === type)?.value || '';
  return { month: `${get('year')}-${get('month')}`, day: `${get('year')}-${get('month')}-${get('day')}` };
}

export function currentReport(deals: ReportDeal[], tasks: ReportTask[], timeZone: string, now = new Date(), pipelines: Pipeline[] = [DEFAULT_PIPELINE]) {
  const { month, day } = localParts(now, timeZone);
  const stages = pipelines.flatMap(pipeline => pipeline.stages.map(stage => {
    const dealIds = deals.filter(deal => deal.stage === stage.id).map(deal => deal.id);
    return { stage: stage.id, name: stage.name, pipeline: pipeline.name, count: dealIds.length, dealIds };
  }));
  const currencies = [...new Set(deals.map(d => d.currency))].sort().map(currency => {
    const open = deals.filter(d => d.currency === currency && stageOutcome(d.stage) === 'open');
    const wonThisMonth = deals.filter(d => d.currency === currency && stageOutcome(d.stage) === 'won' && d.wonClosedAt && localParts(d.wonClosedAt, timeZone).month === month);
    return { currency, open: { count: open.length, valueCents: open.reduce((n, d) => n + d.valueCents, 0), dealIds: open.map(d => d.id) }, wonThisMonth: { count: wonThisMonth.length, valueCents: wonThisMonth.reduce((n, d) => n + d.valueCents, 0), dealIds: wonThisMonth.map(d => d.id) } };
  });
  const overdue = tasks.filter(t => !t.done && t.dueDate && t.dueDate < day);
  return { asOf: now.toISOString(), timeZone, month, today: day, stages, currencies, overdue: { count: overdue.length, taskIds: overdue.map(t => t.id) }, legacyCloseDatesUnknown: deals.filter(d => stageOutcome(d.stage) === 'won' && !d.wonClosedAt).length };
}
