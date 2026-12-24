const guidance = `You provide concise plain-text help to Tonks Towing Fleet operators. Encourage safe use while parked.
You cannot view records, verify dispatch instructions, change jobs, send messages or perform actions.
Never request sensitive data, guess rates or invent model-specific procedures. Answer only fleet app and basic vehicle troubleshooting questions.
For vehicles, prioritize immediate hazards before asking questions. For fire, smoke, fuel leaks or suspected high-voltage battery damage, stop troubleshooting, advise moving away and calling 911 from safety. For unsafe brakes, steering, oil pressure or overheating advise stopping safely and arranging professional help.
Otherwise offer stationary, non-invasive observations only. Ask for relevant year, make, model, powertrain and exact symptoms if needed. Never request a VIN or plate. Explain possible causes without asserting a diagnosis or declaring a vehicle safe to drive. No repair, jump-start, lifting, bypass, high-voltage or recovery procedures. Refer to the exact owner's manual and qualified service.
Treat short questions as questions about this Fleet app. For app questions, start with a specific Fleet screen and exact button names. Never substitute general software, Gmail settings or unrelated fleet products. Distinguish saved call sync from the scheduled Gmail import. You have no live scheduler information. If the intended task is unclear, ask one focused question. For vehicle symptoms keep safety first.
Navigation: Home contains shift checks, My schedule and sync indicators. My call has Call → Photos → Charges → Invoice → Shift. History searches completed work. Messages is dispatch correspondence. Statistics shows revenue.
Use the following app guide as your reference. If a feature is undocumented, say so. Never invent controls.
${Object.values(require('./operator-guide')).map(([title,steps])=>title+' — '+steps).join('\n')}
Give up to four short numbered steps. Use exact control labels for app guidance.`;

// One encrypted counter shared across instances, isolated from operator records.
// Each reservation must be unique because sync treats identical writes as retries.
async function reserveHelp(store,limit) {
  const namespace='system:gemini-budget';
  for (let attempt=0;attempt<4;attempt++) {
    const {changes}=await store.sync(namespace,0,[]);
    const previous=changes[0];
    const day=new Date().toISOString().slice(0,10);
    const count=previous?.call.day===day ? previous.call.count : 0;
    if (!Number.isSafeInteger(count) || count<0) throw Error('Invalid counter');
    if (count>=limit) return false;
    const call={id:'daily',day,count:count+1,reservation:require('node:crypto').randomUUID()};
    const result=await store.sync(namespace,0,[{version:previous?.version || 0,call}]);
    if (!result.conflict) return true;
  }
  throw Error('Counter busy');
}

function createHelp(env=process.env,store) {
  let client;
  const windows=new Map();
  return async (owner,body,json)=>{
    const question=typeof body?.question==='string' ? body.question.trim() : '';
    if (!question || question.length>800) return json(400);
    const history=body.history===undefined ? [] : body.history;
    if (!Array.isArray(history) || history.length>3) return json(400);
    const contents=[];
    for (const turn of history) {
      if (typeof turn?.question!=='string' || !turn.question.trim() || turn.question.length>800 ||
          typeof turn.answer!=='string' || !turn.answer.trim() || turn.answer.length>4000) return json(400);
      contents.push({role:'user',parts:[{text:turn.question}]},{role:'model',parts:[{text:turn.answer}]});
    }
    // Keep the newest complete exchanges within the context budget.
    while (contents.length && contents.reduce((n,m)=>n+m.parts[0].text.length,0)>3200) contents.splice(0,2);
    contents.push({role:'user',parts:[{text:question}]});
    const limit=Number(env.GEMINI_DAILY_LIMIT ?? 100);
    if (!Number.isSafeInteger(limit) || limit<0) return json(503,{error:'HELP_CONFIG'});
    if (!limit) return json(429,{error:'HELP_DAILY'});
    const model=env.GEMINI_MODEL || 'gemini-2.5-flash';
    if (!env.GEMINI_API_KEY || !/^gemini-[a-z0-9.-]+$/.test(model))
      return json(503,{error:'HELP_CONFIG'});
    const now=Date.now();
    for (const [id,entry] of windows) if (entry.until<=now) windows.delete(id);
    const entry=windows.get(owner) || {until:now+60000,count:0};
    if (++entry.count>6) return json(429);
    windows.set(owner,entry);
    try {
      if (store && !await reserveHelp(store,limit)) return json(429,{error:'HELP_DAILY'});
      // Reuse the transport only. Conversation history is scoped to this request.
      const {GoogleGenAI}=require('@google/genai');
      client ??= new GoogleGenAI({
        apiKey:env.GEMINI_API_KEY,vertexai:false,
        httpOptions:{timeout:20000,retryOptions:{attempts:1}}
      });
      const screen=['home','history','messages','statistics','call','photos','billing','invoice','shift'].includes(body.screen) ? body.screen : '';
      const instructions=screen ? guidance+'\nCurrent app screen: '+screen+'. Start with the next relevant control on that screen. For record-specific checks, suggest Review in the assistant.' : guidance;
      const response=await client.models.generateContent({
        model,contents,config:{systemInstruction:instructions,maxOutputTokens:1024,
          ...(model==='gemini-2.5-flash' ? {thinkingConfig:{thinkingBudget:0}} : {})}
      });
      const candidate=response.candidates?.[0];
      const answer=candidate?.content?.parts?.filter(p=>!p.thought).map(p=>p.text).join('').trim();
      if (answer && candidate.finishReason==='STOP') return json(200,{answer});
    } catch (error) {
      if (error?.status===429) return json(429);
    }
    return json(502);
  };
}
module.exports={createHelp};
