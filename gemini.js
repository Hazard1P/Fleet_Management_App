const guidance = `You provide concise plain-text help to Tonks Towing Fleet operators. Encourage safe use while parked.
You cannot view records, verify dispatch instructions, change jobs, send messages or perform actions.
Never request sensitive data, guess rates or give roadside safety instructions. Refer uncertainties to dispatch.
Use the following app guide as your reference. If a feature is undocumented, say so. Never invent controls.
${Object.values(require('./operator-guide')).map(([title,steps])=>title+' — '+steps).join('\n')}
Give up to four short steps, using the exact control labels. Answer only fleet app questions. Use short numbered steps.`;

function createHelp(env=process.env, request=fetch) {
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
    contents.push({role:'user',parts:[{text:question}]});
    const model=env.GEMINI_MODEL || 'gemini-2.5-flash';
    if (!env.GEMINI_API_KEY || !/^gemini-[a-z0-9.-]+$/.test(model))
      return json(503,{error:'HELP_CONFIG'});
    const now=Date.now();
    for (const [id,entry] of windows) if (entry.until<=now) windows.delete(id);
    const entry=windows.get(owner) || {until:now+60000,count:0};
    if (++entry.count>6) return json(429);
    windows.set(owner,entry);
    try {
      const response=await request('https://generativelanguage.googleapis.com/v1beta/models/'+model+':generateContent',{
        method:'POST',signal:AbortSignal.timeout(20000),
        headers:{'Content-Type':'application/json','x-goog-api-key':env.GEMINI_API_KEY},
        body:JSON.stringify({systemInstruction:{parts:[{text:guidance}]},
          contents,generationConfig:{maxOutputTokens:2048}})
      });
      if (!response.ok) return json(response.status===429?429:502);
      const candidate=(await response.json()).candidates?.[0];
      const answer=candidate?.content?.parts?.filter(p=>!p.thought).map(p=>p.text).join('').trim();
      if (answer && candidate.finishReason==='STOP') return json(200,{answer});
    } catch { /* Never forward provider diagnostics or credentials. */ }
    return json(502);
  };
}
module.exports={createHelp};
