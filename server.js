import express from 'express';
import { YemotRouter } from 'yemot-router2';

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.7-flash';

// מספרים מורשים, מופרדים בפסיקים. ריק = כולם
const ALLOWED = (process.env.ALLOWED_PHONES || '').split(',').map(s => s.trim()).filter(Boolean);
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 20); // שאלות ביום למתקשר
const usage = new Map(); // נשמר בזיכרון, מתאפס בהפעלה מחדש

const SYSTEM = `אתה עוזר בקו טלפון לציבור שומר תורה ומצוות.
ענה בעברית פשוטה, בשלושה משפטים לכל היותר, בלי סימנים מיוחדים ובלי רשימות.
שמור על לשון נקיה וצניעות. בנושאים אישיים או אינטימיים, ובשאלות שמערערות על יסודות האמונה,
אמור בנימוס שאינך עוסק בכך והפנה לרב.
אל תפסוק הלכה. בסכנת חיים הפנה מיד לטלפון 101.`;

let extToken = ''; // מפתח ימות שמגיע מ-ext.ini
const cleanToken = v => String(v || '').replace(/token=|["'\s]/g, '');

const say = data => [{ type: 'text', data }];
const clean = { removeInvalidChars: true };

const router = YemotRouter({ printLog: true });

router.get('/', async (call) => {
  if (ALLOWED.length && !ALLOWED.includes(call.phone)) {
    return call.id_list_message(say('המספר אינו מורשה'), clean);
  }

  const history = [];
  let prompt = 'שלום, אמור את שאלתך ובסיום הקש סולמית';

  while (true) {
    const file = await call.read(say(prompt), 'record', { ...clean, no_confirm_menu: true, max_length: 30 });

    const key = `${call.phone}:${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' })}`;
    const count = usage.get(key) || 0;
    if (count >= DAILY_LIMIT) {
      return call.id_list_message(say('הגעת למכסה היומית, להתראות'), clean);
    }
    usage.set(key, count + 1);

    try {
      const path = encodeURIComponent(`ivr2:${file}`);
      const raw = cleanToken(extToken || process.env.YEMOT_TOKEN);
      console.log(`yemot token: from ${extToken ? 'ext.ini' : 'render'}, length ${raw.length}`);
      const token = encodeURIComponent(raw);
      const rec = await fetch(`https://www.call2all.co.il/ym/api/DownloadFile?token=${token}&path=${path}`, { signal: AbortSignal.timeout(10000) });
      const audio = Buffer.from(await rec.arrayBuffer());
      if (!rec.ok || audio.subarray(0, 4).toString() !== 'RIFF') throw new Error(`Yemot: ${audio.toString().slice(0, 200)}`);
      const question = { role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data: audio.toString('base64') } }] };
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM }] },
          contents: [...history, question]
        })
      });
      if (!res.ok) throw new Error(`Gemini ${res.status}: ${await res.text()}`);
      const json = await res.json();
      const answer = (json.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join(' ').trim();
      if (!answer) throw new Error('empty answer');
      history.push(question, { role: 'model', parts: [{ text: answer }] });
      if (history.length > 6) history.splice(0, 2);
      prompt = `${answer} לשאלה נוספת דבר ובסיום הקש סולמית`;
    } catch (err) {
      console.error(err);
      prompt = 'אירעה תקלה, אנא שאל שוב';
    }
  }
});

const app = express();
app.use('/yemot', (req, res, next) => {
  if (req.query.ApiYemotToken) extToken = String(req.query.ApiYemotToken);
  next();
}, router);
app.listen(process.env.PORT || 3000);
