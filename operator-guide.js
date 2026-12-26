// Public instructions shared by the instant guides and Gemini. Never include account data.
const vehicleGuide = {
  noStart:['Won’t start · clicks or silence','With the vehicle secured and safely parked, note whether the dash is dark, dim or bright. Rapid clicks can indicate low 12 V power. A single click can have several causes. Check for a key warning and confirm Park on an automatic. Avoid repeated attempts.'],
  cranks:['Cranks but won’t start','If the engine turns over normally, check the fuel gauge and any security or key warning. Stop cranking. If you smell fuel, move away and call 911 from a safe place. Otherwise report the symptoms for diagnosis.'],
  battery:['Dead battery or charging light','Dim lights may indicate a weak 12 V battery. A battery light that stays on with the engine running can indicate a charging fault. Arrange service. Never boost a damaged, leaking, swollen or frozen battery. Follow the manufacturer’s procedure for the exact model.'],
  heat:['Overheating or steam','Stop safely and shut off the engine. Stay clear of steam. Keep the hood closed while steaming and never remove a hot coolant cap. Arrange a tow. If smoke or fire is possible, move away and call 911.'],
  warning:['Warning lights or rough running','Note the exact symbol, colour, message and whether it flashes. For low oil pressure, brake or steering trouble, a flashing check engine light or severe shaking, stop safely, turn off the vehicle and arrange a tow. Check the owner’s manual for the symbol.'],
  tire:['Flat tire or low tire pressure','From a safe position look for a flat, bulge or sidewall cut. Do not drive on a flat or damaged tire. For a pressure warning with no visible damage, check cold pressure against the door placard when safe. A normal appearance cannot rule out low pressure.'],
  electric:['EV or hybrid won’t move','Look for READY and dashboard warnings. A quiet vehicle may be powered on. A charged traction battery does not rule out a weak 12 V battery. Never touch high-voltage parts or orange cables. For suspected battery damage, heat, hissing or smoke, move away and call 911.']
};
const operatorGuide = {
  ...vehicleGuide,
  sync:['Check production sync','On Home, Calls synced reports saved job changes. Tap Gmail to see the last scheduled mailbox check. If it says Off, choose Enable background sync. For Check scheduler, ask the administrator to verify fleet-gmail-minute in Supabase Cron. For a missing job, open My call → Find a call → Check last 24 hours.'],
  sound:['Hear dispatch alerts','While parked, open Dispatch permissions to enable phone notifications or in-app sound independently. The browser asks for notification access only when you tap Enable notifications. Open Dispatch sound and tap Enable sound or Test sound. Test sound checks the foreground tone using media volume. Enable Dispatch notifications for Android sound when Fleet is hidden, screen-locked or closed. A visible armed Fleet page plays the in-app alert and requests a silent web notification to avoid another sound. Reopen Fleet and tap once if Chrome needs to arm sound.'],
  schedule:['Edit my schedule','Open Home → My schedule → Plan or edit a shift. Choose the date and Shift type. Use Vancouver time and the date the shift starts, including overnight shifts.'],
  messages:['Send a dispatch message','Choose Messages → Connect Gmail if needed. Enter Subject and Message, then choose Review and send. For the original call sender, use My call → Call emails instead.'],
  service:['Work through a call','Confirm the pickup, then choose Start · En route. When safely parked, choose On location · Start service. Tap Start standby when waiting and End standby to resume service. Record recovery separately. Choose Vehicle picked up for a tow or Complete service · No tow for roadside work. Review charges before invoicing.'],
  imports:['Review imported calls','Open Home → Review imported calls. See the newest dispatches first, filter Needs review, Missing details or All imported, and search by call number, vehicle or address. Open a call to check its linked email and details. Review invoice opens the invoice for that exact call. Use Check Gmail for existing invoice to associate a verified prior sent invoice. Mark reviewed only after checking; it does not start timing, confirm assignment or change charges. New Gmail updates return the call to Needs review.'],
  missing:['Find a missing call','Open My call and expand the call list. Check the signed-in Gmail account, then choose Check last 24 hours. Enter the call number and use Search Gmail for this call number if offered.'],
  change:['Dispatch changed my job','If dispatch takes you off a call, tap Undispatched · Release call below the work buttons and confirm. This stops timing and emails the original sender without sending an invoice. Check Released to retry an unconfirmed notice. For an alert, tap Review or View all. Check Call emails and confirm with dispatch. Release call removes it from Active. Keep assignment continues the job. Released calls can be restored. Reviewing a new call leaves the previous timer running. Confirm the change with dispatch before ending work on the original call.'],
  time:['Correct a call time','On Call, open Call history and time corrections. Check the affected interval and correct the times. Review Charges again before saving the invoice.'],
  photos:['Send vehicle photos','Check the call number in Photos. Add the four corners, VIN, keys and odometer. Confirm the saved photos before sending to dispatch. The odometer travels in a separate email. If delivery is uncertain, check Gmail Sent before retrying.'],
  charges:['Check billable time','In Charges, choose Impound or Accident for RCMP. Choose the impound GVW class or the approved ICBC CAT. For CAT I or II tows, enter the period and distance. Tap Service rates, then Time to check standby, recovery and clean-up. Review the suggested quantities in Charges and adjust them if needed. On Invoice, tap Gemini review to check charges on this device.'],
  invoice:['Save or send an invoice','If rates are missing, open Charges → Manual charges. Enter a description and approved total including any surcharge, then tap Add charge. On Invoice, check each item and the total. Use Save invoice to keep it on the call. For delivery, choose Review and email invoice and verify the recipient against the original call email.'],
  shift:['Finish shift billing','Use Shift → Clock for truck checks and clocking in or out. Open Shift → History to review past invoices. Search by call, invoice, vehicle or charge. Filter by status, provider, received dates or flagged items. Expand a result to see saved items and timing. Autofill from Gmail previews missing fields across matching pages. If a scan pauses, retry, skip that call or review checked calls. Apply verified fields after checking them. Review matching invoices selects eligible calls across all pages. Uncheck exceptions, save drafts, then review recipients and confirm email. Open Saved invoice review on Invoice to compare timing with billed items. Verify service-date rates before adding a suggested charge. In Shift → Invoices, expand Items, photos & payment to check the invoice number, method and receipt references. Choose Review and send invoices. Clocking out alone does not send invoices. Open Shift → Reports, select a recorded shift (or a manual time window), review call, job and invoice references, then copy the report or download CSV for accounting. For a completed shift, Review & email summary sends a separate summary and CSV to the same dispatch address as photos, after you review and confirm. Enter missing job numbers in View or edit call details.'],
  clock:['Clock in or out','On Home, complete the pre-trip checks and opening odometer before Clock in. At shift end, open Finish shift & post-trip checks. Confirm the account and closing reading, review open calls and tap Finish shift & clock out. The finished shift report opens automatically. Review pending invoices before sending. Reopen the recorded shift from Shift → Reports if needed.'],
  mail:['Reply to the right person','Messages is for dispatch. To reply about a specific call, open that call, expand Call emails, check the original sender, type your message and choose Review reply.'],
  history:['Review an older job','Open History and find the completed or invoiced call. Check the call number before editing. On Call, expand View or edit call details. Check the saved invoice before sending anything again.'],
  revenue:['Check invoiced revenue','In Statistics, choose Today, This week, This month, All time or Custom. Compare Invoiced revenue in CAD with Revenue by provider. Invoiced amounts do not confirm payment.']
};
if (typeof module!=='undefined') module.exports=operatorGuide;

// Match only routine, unambiguous requests. Leave complex symptoms to the operator.
function localHelp(question) {
  const text=question.toLowerCase().trim().replace(/[?.!]+$/,'').replace(/\s+/g,' ')
    .replace(/^(how (do|can|should) i |how to |help me with this topic — )/,'');
  const aliases=[
    ['sync',/^(?:(?:check|fix|refresh|is|why is|why isn't) )?(?:my |the )?(?:production |gmail |call |background |app )?(?:sync|syncing|not syncing)(?: status| working| running)?$|^(?:why (?:are|is) )?(?:my )?(?:gmail|production|calls|the app) (?:is |are |isn't |aren't )?(?:not )?syncing$/],
    ['sound',/^(?:enable|test|hear|turn on) (?:dispatch |notification )?(?:sound|alerts)$/],
    ['schedule',/^(?:edit|view|change|find|see) (?:my |the )?schedule$/],
    ['messages',/^(?:send (?:a )?message to|email|message) dispatch$/],
    ['service',/^(start|complete|work through) (a |my |the )?(call|tow|service call)$/],
    ['change',/^(dispatch changed my call|my call changed|my call was reassigned)$/],
    ['imports',/^(?:review|view|check|find) (?:my |the )?imported calls$/],
    ['missing',/^(find (a |my )?missing call|my call is missing|missing call)$/],
    ['invoice',/^(send|save|email) (an? |my |the )?invoice$/],
    ['photos',/^send (my |the |vehicle )?photos( to dispatch)?$/],
    ['shift',/^(finish|close|end) (my |the )?shift$/],
    ['clock',/^clock (in|out)$/],
    ['revenue',/^(check|view|see) (my )?revenue$/],
    ['time',/^(fix|correct|edit) (a |my )?call time$/],
    ['history',/^(find|view) (old|completed) calls$/]
  ];
  const key=aliases.find(([,pattern])=>pattern.test(text))?.[0] ||
    Object.keys(operatorGuide).find(k=>operatorGuide[k][0].toLowerCase()===text);
  return key ? operatorGuide[key][1] : '';
}
