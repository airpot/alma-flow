import {createHash} from 'node:crypto';
import * as tasks from './business-tasks.mjs?v=3.4.0';

export function planTriage(snapshot,state){
 if(tasks.isQualifiedSnapshot?.(snapshot)!==true||state?.ok!==true||!Array.isArray(state.plans)||!Array.isArray(state.items)||!Array.isArray(snapshot.reviewIds)||!Array.isArray(snapshot.tasks))return [];
 const plans=state.plans.filter(p=>p?.closed===false);
 if(plans.length!==1||plans[0].automatic!==true||!['project','goal','version'].every(k=>plans[0][k]===snapshot[k]))return [];
 const mapped=new Set(state.items.filter(i=>['project','goal','version'].every(k=>i?.[k]===snapshot[k])&&typeof i.businessId==='string'&&i.id!==i.businessId).map(i=>i.businessId));
 const eligible=new Set(snapshot.tasks.filter(card=>!['done','archived','merged','cancelled','blocked'].includes(card.state)).map(card=>card.id));
 return [...new Set(snapshot.reviewIds)].filter(id=>typeof id==='string'&&id&&eligible.has(id)&&!mapped.has(id)).sort().map(businessId=>({businessId,step:'triage',id:'triage-'+createHash('sha256').update(JSON.stringify([snapshot.project,snapshot.goal,snapshot.version,businessId])).digest('hex').slice(0,16),role:'researcher',depends:[],next:'核查业务任务并确定后续步骤'}));
}
