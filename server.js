import express from 'express';
import { YemotRouter } from 'yemot-router2';

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.7-flash';

// מספרים מורשים, מופרדים בפסיקים. ריק = כולם
const ALLOWED = (process.env.ALLOWED_PHONES || '').split(',').map(s => s.trim()).filter(Boolean);
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 20); // שאלות ביום למתקשר
const usage = new Map(); // נשמר בזיכרון, מתאפס בהפעלה מחדש

const SYSTEM = `אתה עוזר בקו טלפון לציבור שומר תורה ומצוות.
ענה ישירות ובמדויק על השאלה עצמה, בעברית פשוטה, עד ארבעה משפטים, בלי סימנים מיוחדים ובלי רשימות.
ענה בעצמך על ידע כללי, ובכלל זה הלכות פשוטות וידועות כמו ברכות. הפנה לרב רק כשנדרשת הכרעה הלכתית במקרה אישי.
אל תשלח את השואל לבדוק בחדשות או באתרים. אם אינך יודע, אמור זאת בקצרה ואל תמציא.
השאלה הוקלדה במקשי טלפון ועלולות להיות בה טעויות. אם אינה ברורה, בקש להקליד שוב.
שמור על לשון נקיה וצניעות. בנושאים אישיים או אינטימיים, ובשאלות שמערערות על יסודות האמונה, אמור בנימוס שאינך עוסק בכך.
בסכנת חיים הפנה מיד לטלפון 101.`;

// אם מודל עמוס או לא זמין, עוברים לבא בתור
const MODELS = [...new Set([MODEL, 'gemini-flash-latest', 'gemini-3.6-flash', 'gemini-flash-lite-latest'])];

async function askGemini(contents) {
  let lastError;
  for (const [i, model] of [MODELS[0], ...MODELS].entries()) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: `${SYSTEM}\nהתאריך היום: ${new Date().toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' })}` }] },
          contents,
          ...(i === 0 ? { tools: [{ google_search: {} }] } : {}) // חיפוש, אם זמין במפתח
        })
      });
      if (!res.ok) throw new Error(`Gemini ${res.status}: ${await res.text()}`);
      const json = await res.json();
      const answer = (json.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join(' ').trim();
      if (!answer) throw new Error('empty answer');
      console.log(`answered by ${model}`);
      return answer;
    } catch (err) {
      console.error(model, err.message);
      lastError = err;
    }
  }
  throw lastError;
}

const say = data => [{ type: 'text', data }];
const clean = { removeInvalidChars: true };

const router = YemotRouter({ printLog: true });

router.get('/', async (call) => {
  if (ALLOWED.length && !ALLOWED.includes(call.phone)) {
    return call.id_list_message(say('המספר אינו מורשה'), clean);
  }

  const history = [];
  let prompt = 'שלום, הקלד את שאלתך ובסיום הקש סולמית';

  while (true) {
    const typed = await call.read(say(prompt), 'tap', {
      ...clean, typing_playback_mode: 'HebrewKeyboard', max_digits: '', sec_wait: 15, block_asterisk_key: false
    });

    const key = `${call.phone}:${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' })}`;
    const count = usage.get(key) || 0;
    if (count >= DAILY_LIMIT) {
      return call.id_list_message(say('הגעת למכסה היומית, להתראות'), clean);
    }
    usage.set(key, count + 1);

    try {
      const question = { role: 'user', parts: [{ text: typed }] };
      const answer = await askGemini([...history, question]);
      history.push(question, { role: 'model', parts: [{ text: answer }] });
      if (history.length > 6) history.splice(0, 2);
      prompt = `${answer} לשאלה נוספת הקלד ובסיום הקש סולמית`;
    } catch (err) {
      console.error(err);
      prompt = 'אירעה תקלה, אנא שאל שוב';
    }
  }
});

const app = express();
app.use('/yemot', router);
app.listen(process.env.PORT || 3000);
