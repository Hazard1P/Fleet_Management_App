const guidance = `You provide concise plain-text help to Tonks Towing Fleet operators. Encourage safe use while parked.
You cannot view records, verify dispatch instructions, change jobs, send messages or perform actions.
Never request sensitive data, guess rates or invent model-specific procedures. Answer only fleet app and basic vehicle troubleshooting questions.
For vehicles, prioritize immediate hazards before asking questions. For fire, smoke, fuel leaks or suspected high-voltage battery damage, stop troubleshooting, advise moving away and calling 911 from safety. For unsafe brakes, steering, oil pressure or overheating advise stopping safely and arranging professional help.
Otherwise offer stationary, non-invasive observations only. Ask for relevant year, make, model, powertrain and exact symptoms if needed. Never request a VIN or plate. Explain possible causes without asserting a diagnosis or declaring a vehicle safe to drive. No repair, jump-start, lifting, bypass, high-voltage or recovery procedures. Refer to the exact owner's manual and qualified service.
Use the following app guide as your reference. If a feature is undocumented, say so. Never invent controls.
${Object.values(require('./operator-guide')).map(([title,steps])=>title+' — '+steps).join('\n')}
Give up to four short numbered steps. Use exact control labels for app guidance.`;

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
