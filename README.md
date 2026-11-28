# Ziina ↔ Zoho Books

منصة لإنشاء روابط دفع Ziina ومتابعتها، ثم إصدار الفاتورة وتسجيل الدفعة في Zoho Books بضغطة زر.

## كيف يعمل
1. **إنشاء رابط** (`/links/new` أو `/quick-link`) ← يُنشأ Payment Intent في Ziina ويُحفظ مع بيانات العميل.
   > Ziina API لا يوفّر قائمة بالدفعات ولا يُرجع بيانات الدافع، لذلك يجب إنشاء الروابط من هذا التطبيق حتى تُتابَع تلقائيًا.
2. **المتابعة**: Ziina يُرسل Webhook عند تغيّر الحالة، ومهمة Cron كل 10 دقائق تحدّث الدفعات المعلّقة احتياطيًا.
3. **القائمة** (`/payments`) مقسّمة: مدفوع بدون فاتورة / فاتورة بدون دفعة / مكتمل / بانتظار الدفع / أخطاء / فشل.
4. **الترحيل إلى Zoho**: اختيار الخدمة ← البحث عن العميل (إيميل ← هاتف ← اسم) أو إنشاؤه ← فاتورة (`reference_number` = رقم دفعة Ziina) ← تسجيل الدفعة بتاريخ الدفع مع رسوم Ziina كـ bank charges ← إرسال إيميل اختياري (الافتراضي: لا).
   كل خطوة تبحث في Zoho أولًا، فإعادة التشغيل لا تُنشئ تكرارًا وتكمل من حيث توقفت.
5. **استيراد** (`/import`): ملف CSV من لوحة Ziina، أو جلب دفعة برقمها.

## التشغيل محليًا
```bash
npm install
cp .env.example .env      # ثم عبّئ القيم (DATABASE_URL = رابط MySQL)
npx prisma migrate deploy
npm run dev               # http://localhost:3000
npm test
```

## الإعداد

### Ziina
- أنشئ API token من `ziina.com/business/connect` ← "Other builder or custom" (صلاحية `write_payment_intents`) وضعه في `ZIINA_API_TOKEN`.
- اجعل `ZIINA_TEST_MODE="true"` للتجربة ثم `false` للإنتاج.
- بعد النشر على رابط عام: الإعدادات ← **تسجيل الـ Webhook** (يستخدم `ZIINA_WEBHOOK_SECRET` للتوقيع).

### Zoho Books (Self Client)
1. افتح [Zoho API Console](https://api-console.zoho.com/) (بنفس الـ DC الخاص بحسابك، مثلًا `.com` أو `.sa`) ← **Self Client**.
2. انسخ Client ID / Secret.
3. في تبويب Generate Code استخدم scopes:
   `ZohoBooks.contacts.ALL,ZohoBooks.invoices.ALL,ZohoBooks.customerpayments.ALL,ZohoBooks.settings.READ,ZohoBooks.accountants.READ`
4. الأسهل: شغّل `npm run zoho:setup` والصق القيم، وسيحفظ كل شيء في `.env` تلقائيًا. أو يدويًا بدّل الكود بـ refresh token:
   ```bash
   curl -X POST "https://accounts.zoho.com/oauth/v2/token?grant_type=authorization_code&client_id=ID&client_secret=SECRET&code=CODE"
   ```
5. ضع `ZOHO_REFRESH_TOKEN` و`ZOHO_ORG_ID` (من Zoho Books ← Settings ← Organization Profile) و`ZOHO_DC`.
6. في الإعدادات داخل التطبيق اختر الحساب الذي تُودَع فيه دفعات Ziina (يُنصح بحساب باسم Ziina).

### Stripe (اختياري، قراءة فقط)
1. في Stripe: **Developers → API keys → Create restricted key**.
2. صلاحيات **Read** فقط على: Balance, Balance transactions, Charges, Customers, Invoices (والباقي None).
3. ضع المفتاح (`rk_live_...`) في `STRIPE_SECRET_KEY` في Coolify ثم Redeploy.
4. أول مزامنة تجلب كل التاريخ، وبعدها كل 10 دقائق مع المهمة المجدولة (أو زر **مزامنة Stripe** في صفحة الدفعات).

دفعات Stripe تظهر في نفس القائمة بشارة **Stripe** وبالمبلغ المسوّى بالدرهم ورسوم Stripe، وتُصدر لها فواتير Zoho وتُخصص للشركاء كدفعات Ziina. فواتير Stripe في صفحة **فواتير Stripe**. تحويلات Stripe إلى Wio (من Network International) تُصنف تلقائيًا تحويلًا من حساب Stripe.

## PayPal (اختياري، قراءة ومحاسبة)
- أنشئ تطبيق حساب PayPal Business في [Apps & Credentials](https://developer.paypal.com/dashboard/applications)، واختر Live وفعّل **Transaction Search**. أضف `PAYPAL_CLIENT_ID` و`PAYPAL_CLIENT_SECRET` و`PAYPAL_MODE=live` إلى متغيرات Coolify ثم أعد النشر. لا تُحفظ المفاتيح في المتصفح أو المستودع.
- الإعدادات تعرض فحص الاتصال والأرصدة الأصلية وآخر مزامنة والحركات التي تحتاج مراجعة. زر **مزامنة PayPal** في الدفعات يستورد التاريخ على دفعات دون تكرار، والمهمة الحالية كل 10 دقائق تتابع المزامنة. تدعم التقارير آخر ثلاث سنوات، وبحثاً لا يتجاوز 31 يوماً، وقد تتأخر أحدث الحركات 3 ساعات. يمكن تحديد بداية لاحقة عبر `PAYPAL_SYNC_START_DATE`.
- الدفعات الواردة فقط تُسجل كمبيعات؛ الإيداعات والسحوبات والتحويلات والصرف بالعملات ليست مبيعات. تُقرأ العمولات الفعلية ومرجع الاسترداد من التقارير، وتُحفظ حركات الاسترداد قبل/بعد وصول أصل الدفعة، ثم يُعاد احتساب الإجمالي دون جمع الاسترداد مرتين. رسوم الدفعات المستردة بالكامل تبقى محسوبة ما لم يُرجعها PayPal.
- PayPal لا يحتفظ برصيد AED: يُحفظ المبلغ والعمولة بالعملة الأصلية مع تقييم محاسبي بالدرهم. الدولار افتراضياً 3.6725؛ للعملات الأخرى ضع JSON في `PAYPAL_AED_RATES` مثل `{"EUR":4.01}`. يُثبّت السعر عند أول تقييم للدفعة ولا يتغير تاريخها بتغيير الإعداد. العملات دون سعر لا تدخل أرصدة الشركاء أو فواتير AED. هذا تقييم محاسبي وليس صافي مبلغ التحويل البنكي الفعلي.
- عند استيراد كشف البنك، الإيداعات باسم PayPal تُقترح **تحويلات من PayPal**. راجع أي إيداعات قديمة سجلت كإيرادات أخرى لتجنب تكرار الإيراد. السحوبات والمصاريف والرسوم المنفصلة والتحويلات بين العملات والحركات غير المرتبطة تظهر للمراجعة؛ تُسجل في القيود بمبالغ البنك الفعلية وبالمستفيد المناسب، ولا يُنشئ التكامل تحويلات مالية.
- التكامل لحساب تجاري واحد؛ غيّر المفاتيح لنفس الحساب فقط. بيئة Sandbox لها أحداث ومؤشر مزامنة منفصلان، ولا تدخل دفعاتها الأرصدة الفعلية.

## النشر على Coolify (من GitHub)

1. **قاعدة البيانات**: MySQL 8 داخل Coolify (Access: Private).
2. **New Resource ← Application ← GitHub** واختر المستودع، و**Build Pack: Dockerfile**، والمنفذ **3000**.
3. **Domains**: `https://pay.foxstrik.com` (سجل DNS من نوع A يشير إلى خادم Coolify).
4. **Environment Variables**: كل ما في `.env.example`، مع:
   - `DATABASE_URL` = قيمة **MySQL URL (internal)** من صفحة قاعدة البيانات.
   - `APP_URL=https://pay.foxstrik.com`
   - `ZIINA_TEST_MODE=false` عند الانتقال للإنتاج.
5. **Deploy**. الحاوية تطبّق الـ migrations تلقائيًا عند كل تشغيل (`prisma migrate deploy`).
6. بعد النجاح: الإعدادات ← **تسجيل الـ Webhook في Ziina**.

### Cron
في Coolify ← التطبيق ← **Scheduled Tasks** ← أضف مهمة كل 10 دقائق (`*/10 * * * *`) بالأمر:
```bash
wget -qO- --header="Authorization: Bearer $CRON_SECRET" http://127.0.0.1:3000/api/cron/refresh
```
تحدّث حالات Ziina المعلّقة وتطابق الدفعات مع Zoho تلقائيًا.

## ملاحظات
- حسابات الشركاء: تُخصم عمولة بوابة الدفع من دفعات كل شريك أولاً، ثم حصته من رسوم البنك والتحويل ومصاريف الشركة (بعد خصم الإيرادات الأخرى) بنسبة صافي دفعاته، ثم مصاريفه الشخصية وما استلمه. تظهر التفاصيل في البطاقة وكشف الحساب.
- في عملية المصروف، **دُفع من** يحدد مصدر المال و**المستفيد من المصروف** يحدد من يتحمل التكلفة: الشركة (مشترك) أو شريك محدد (شخصي). المصاريف التي يدفعها شريك من حسابه تُضاف إلى مستحقاته، والتكلفة تُحمّل على المستفيد. المصاريف الشخصية سحوبات من مستحقات الشريك ولا تخفض ربح الشركة.
- ترحيل `20261128000000_expense_beneficiary` يضيف المستفيد دون تغيير تصنيف المصاريف السابقة؛ تبقى للشركة إلى أن تُعدّل يدوياً. يُطبق تلقائياً عند تشغيل حاوية النشر، أو محلياً بالأمر `npx prisma migrate deploy`.
- المبالغ داخليًا بالفلس (1 AED = 100). الحد الأدنى لـ Ziina: 2 AED.
- الفواتير بدون ضريبة (VAT). لتفعيلها عدّل `tax_id` في `src/lib/zoho.ts` → `createInvoice`.
- صيغة CSV من Ziina غير موثقة؛ صفحة الاستيراد تسمح بمطابقة الأعمدة يدويًا.
- حد Zoho: 100 طلب/دقيقة؛ العميل يعيد المحاولة تلقائيًا عند 429.
