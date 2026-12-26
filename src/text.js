const keys = ['hi','CUSTOMER_NOT_REACHABLE','ADDRESS_ISSUE','FUTURE_DELIVERY_REQUESTED','CUSTOMER_REFUSED','COD_NOT_READY','confirm','address','pin','date','done','optout','bye','promise','offtopic','team','reminder','date_options','slot_question','date_invalid_sunday','date_invalid_range','date_invalid','tomorrow_label','day_after_tomorrow_label','slot_morning','slot_afternoon','slot_evening','revision_hint','action_unavailable'];
const rows = {
en: ['Hi, this is {greeting_name} about your {brand} order.','We could not reach you.','Your address seems incomplete. Please send house number, area, landmark and pincode.','Let’s choose a day for delivery.','The order was marked as refused. Do you still want it?','Cash was not ready. You can pay online, or choose another day.','Please confirm: {x}. Reply Yes or No.','Please send house number, area, landmark and pincode.','That pincode is not valid or not served. Please check it.','We deliver from today to 3 days ahead, not on Sundays. Please pick another day and time.','Done, this is updated.','You will not get any more messages.','Understood. Our team is available if you need help.','I cannot offer discounts or refunds. I can arrange re-delivery or a return.','I can only help with this delivery.','Our team will take this up.','Reminder: your delivery is waiting for your reply.','Choose a delivery day (IST):\\n{options}','Which time works: morning, afternoon, or evening?','We cannot schedule Sunday deliveries. Please choose another option:','That date is outside the next 3 days. Please choose another option:','That date is not valid. Please choose another option:','Tomorrow','Day after tomorrow','morning','afternoon','evening','You can also just tell me a time (morning/afternoon/evening).',"I can't arrange that here; our team will contact you."],
hinglish: ['Namaste, {greeting_name} se aapke {brand} order ke baare mein.','Aapse contact nahi ho paya.','Address adhoora lag raha hai. House number, area, landmark aur pincode bhejiye.','Delivery ke liye din choose kijiye.','Order refused mark hua hai. Kya aapko abhi bhi chahiye?','Cash ready nahi tha. Online pay kar sakte hain, ya doosra din choose kijiye.','Confirm kijiye: {x}. Haan ya Nahi?','House number, area, landmark aur pincode bhejiye.','Yeh pincode galat hai ya serviceable nahi. Dobara check kijiye.','Delivery aaj se 3 din tak hoti hai, Sunday ko nahi. Doosra din aur time bataiye.','Ho gaya, update kar diya hai.','Ab aapko koi message nahi aayega.','Theek hai. Zarurat ho to hamari team madad karegi.','Discount ya refund nahi de sakte. Re-delivery ya return kar sakte hain.','Main sirf is delivery mein madad kar sakta hoon.','Hamari team ise dekhegi.','Reminder: aapki delivery aapke reply ka wait kar rahi hai.','Delivery ka din choose kijiye (IST):\\n{options}','Kaunsa time theek rahega: subah, dopahar, ya shaam?','Sunday ko delivery nahi ho sakti. Doosra option choose kijiye:','Yeh date agle 3 din mein nahi hai. Doosra option choose kijiye:','Yeh date valid nahi hai. Doosra option choose kijiye:','Kal','Parso','subah','dopahar','shaam','Aap bas time (subah/dopahar/shaam) bhi bata sakte hain.',"Main yahan yeh arrange nahi kar sakta; hamari team aapse sampark karegi."],
hi: ['नमस्ते, आपके {brand} ऑर्डर के बारे में {greeting_name} से।','आपसे संपर्क नहीं हो पाया।','पता अधूरा है। मकान नंबर, इलाका, लैंडमार्क और पिनकोड भेजें।','डिलीवरी के लिए दिन चुनें।','ऑर्डर अस्वीकार दर्ज हुआ है। क्या आपको अब भी चाहिए?','नकद तैयार नहीं था। ऑनलाइन भुगतान करें या दूसरा दिन चुनें।','पुष्टि करें: {x}। हाँ या नहीं?','मकान नंबर, इलाका, लैंडमार्क और पिनकोड भेजें।','यह पिनकोड गलत है या सेवा में नहीं है। दोबारा जाँचें।','डिलीवरी आज से 3 दिन तक होती है, रविवार को नहीं। दूसरा दिन और समय बताएं।','हो गया, अपडेट कर दिया है।','अब आपको कोई संदेश नहीं आएगा।','ठीक है। ज़रूरत हो तो हमारी टीम मदद करेगी।','छूट या रिफंड नहीं दे सकते। दोबारा डिलीवरी या वापसी कर सकते हैं।','मैं केवल इस डिलीवरी में मदद कर सकता हूँ।','हमारी टीम इसे देखेगी।','याद दिलाना: आपके जवाब का इंतज़ार है।','डिलीवरी का दिन चुनें (IST):\\n{options}','कौन सा समय ठीक रहेगा: सुबह, दोपहर या शाम?','रविवार को डिलीवरी नहीं हो सकती। दूसरा विकल्प चुनें:','यह तारीख अगले 3 दिनों में नहीं है। दूसरा विकल्प चुनें:','यह तारीख सही नहीं है। दूसरा विकल्प चुनें:','कल','परसों','सुबह','दोपहर','शाम','आप बस समय (सुबह/दोपहर/शाम) भी बता सकते हैं।','मैं यहाँ इसकी व्यवस्था नहीं कर सकता; हमारी टीम आपसे संपर्क करेगी।'],
ta: ['வணக்கம், உங்கள் {brand} ஆர்டர் பற்றி {greeting_name}.','உங்களை தொடர்பு கொள்ள முடியவில்லை.','முகவரி முழுமையாக இல்லை. வீட்டு எண், பகுதி, அடையாளம், பின்கோடு அனுப்புங்கள்.','டெலிவரிக்கான நாளைத் தேர்வு செய்யுங்கள்.','ஆர்டர் மறுக்கப்பட்டதாக பதிவாகியுள்ளது. இன்னும் வேண்டுமா?','பணம் தயாராக இல்லை. ஆன்லைனில் செலுத்தலாம் அல்லது வேறு நாளைத் தேர்வு செய்யுங்கள்.','உறுதிப்படுத்துங்கள்: {x}. ஆம் அல்லது இல்லை?','வீட்டு எண், பகுதி, அடையாளம், பின்கோடு அனுப்புங்கள்.','பின்கோடு தவறு அல்லது சேவை இல்லை. சரிபார்க்கவும்.','இன்று முதல் 3 நாட்களுக்குள், ஞாயிறு தவிர. வேறு நாள், நேரம் சொல்லுங்கள்.','முடிந்தது, புதுப்பிக்கப்பட்டது.','இனி செய்திகள் வராது.','சரி. தேவைப்பட்டால் எங்கள் குழு உதவும்.','தள்ளுபடி அல்லது பணத்தைத் திரும்பத் தர முடியாது. மறு டெலிவரி அல்லது ரிட்டர்ன் செய்யலாம்.','இந்த டெலிவரிக்கு மட்டுமே உதவ முடியும்.','எங்கள் குழு இதைக் கவனிக்கும்.','நினைவூட்டல்: உங்கள் பதிலுக்காக காத்திருக்கிறோம்.','டெலிவரி நாளைத் தேர்வு செய்யுங்கள் (IST):\\n{options}','எந்த நேரம் வசதி: காலை, மதியம் அல்லது மாலை?','ஞாயிற்றுக்கிழமை டெலிவரி செய்ய முடியாது. வேறு விருப்பத்தைத் தேர்வு செய்யுங்கள்:','இந்த தேதி அடுத்த 3 நாட்களுக்குள் இல்லை. வேறு விருப்பத்தைத் தேர்வு செய்யுங்கள்:','இந்த தேதி சரியானதல்ல. வேறு விருப்பத்தைத் தேர்வு செய்யுங்கள்:','நாளை','நாளை மறுநாள்','காலை','மதியம்','மாலை','நேரத்தையும் சொல்லலாம் (காலை/மதியம்/மாலை).','இதை இங்கு ஏற்பாடு செய்ய முடியாது; எங்கள் குழு உங்களைத் தொடர்பு கொள்ளும்.']
};
keys.push(
  'address_missing_line1',
  'address_missing_landmark',
  'address_missing_pincode',
  'pincode_not_served'
);
const addressPrompts = {
  en: [
    'Please send your house number and street.',
    'Please send a nearby landmark (a shop, school or temple).',
    'Please send your 6-digit pincode.',
    'Pincode {pincode} is not served. Please send a different 6-digit pincode.'
  ],
  hinglish: [
    'Kripya house number aur street bhejiye.',
    'Kripya paas ka landmark (dukaan, school ya mandir) bhejiye.',
    'Kripya 6-digit pincode bhejiye.',
    'Pincode {pincode} serviceable nahi hai. Kripya alag 6-digit pincode bhejiye.'
  ],
  hi: [
    'कृपया मकान नंबर और सड़क का नाम भेजें।',
    'कृपया पास का कोई लैंडमार्क (दुकान, स्कूल या मंदिर) भेजें।',
    'कृपया 6 अंकों का पिनकोड भेजें।',
    '{pincode} पिनकोड पर सेवा उपलब्ध नहीं है। कृपया अलग 6 अंकों का पिनकोड भेजें।'
  ],
  ta: [
    'வீட்டு எண் மற்றும் தெருவின் பெயரை அனுப்புங்கள்.',
    'அருகிலுள்ள அடையாளத்தை (கடை, பள்ளி அல்லது கோவில்) அனுப்புங்கள்.',
    '6 இலக்க பின்கோடை அனுப்புங்கள்.',
    '{pincode} பின்கோடில் சேவை இல்லை. வேறு 6 இலக்க பின்கோடை அனுப்புங்கள்.'
  ]
};
for (const [lang, prompts] of Object.entries(addressPrompts)) rows[lang].push(...prompts);

const formalRows = {
  en: {
    hi: 'Greetings. This is {greeting_name} regarding your {brand} order.',
    confirm: 'Please confirm: {x}. Reply Yes or No.',
    done: 'The update has been completed.',
    optout: 'You will not receive further messages.',
    bye: 'Acknowledged. Please contact our team if you require assistance.',
    team: 'Our team will assist you with this matter.'
  },
  hinglish: {
    hi: 'Namaskar. {greeting_name} ka aapke {brand} order ke sambandh mein sandesh.',
    confirm: 'Kripya pushti karein: {x}. Haan ya Nahi mein jawab dein.',
    done: 'Update poora kar diya gaya hai.',
    optout: 'Aapko iske baad koi aur sandesh nahi bheja jayega.',
    bye: 'Aapki baat note kar li gayi hai. Sahayata ke liye hamari team se sampark karein.',
    team: 'Hamari team is maamle mein aapki sahayata karegi.'
  },
  hi: {
    hi: 'नमस्कार। आपके {brand} ऑर्डर के संबंध में {greeting_name} की ओर से संदेश।',
    confirm: 'कृपया पुष्टि करें: {x}। हाँ या नहीं में उत्तर दें।',
    done: 'अपडेट पूरा कर दिया गया है।',
    optout: 'आपको इसके बाद कोई संदेश नहीं भेजा जाएगा।',
    bye: 'आपकी बात दर्ज कर ली गई है। सहायता के लिए हमारी टीम से संपर्क करें।',
    team: 'हमारी टीम इस मामले में आपकी सहायता करेगी।'
  },
  ta: {
    hi: 'வணக்கம். உங்கள் {brand} ஆர்டர் தொடர்பாக {greeting_name} அனுப்பும் செய்தி.',
    confirm: 'தயவுசெய்து உறுதிப்படுத்துங்கள்: {x}. ஆம் அல்லது இல்லை என்று பதிலளிக்கவும்.',
    done: 'புதுப்பிப்பு முடிக்கப்பட்டது.',
    optout: 'இனிமேல் உங்களுக்கு செய்திகள் அனுப்பப்படமாட்டாது.',
    bye: 'உங்கள் கோரிக்கை பதிவு செய்யப்பட்டது. உதவிக்கு எங்கள் குழுவைத் தொடர்பு கொள்ளுங்கள்.',
    team: 'இந்த விஷயத்தில் எங்கள் குழு உங்களுக்கு உதவும்.'
  }
};
export const say = (lang, key, vars = {}, tone = 'friendly') => {
  const template = (tone === 'formal' ? formalRows[lang]?.[key] : undefined)
    || rows[lang][keys.indexOf(key)];
  return template
    .replace(/\\n/g, '\n')
    .replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? (v === 'greeting_name' ? 'Dellivery' : ''));
};

export function formatSchedule(lang, date, slot) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC'
  }).formatToParts(new Date(`${date}T00:00:00.000Z`));
  const dateLabel = `${parts.find(part => part.type === 'weekday').value} ${parts.find(part => part.type === 'day').value} ${parts.find(part => part.type === 'month').value}`;
  return `${dateLabel}, ${say(lang, `slot_${slot}`)}`;
}
