# chess coin — خطوات النشر

## 1. GitHub
أنشئ مستودعا جديدا (Private) وارفع الملفات الستة في الجذر مباشرة (بعد فك ضغط zip):
wrangler.jsonc, worker.js, engine.js, index.html, icons.js, README.md

## 2. Cloudflare
Workers & Pages → Create → Import a repository (اختر Workers وليس Pages).
اسم المشروع: chess-coin — أمر النشر: npx wrangler deploy

## 3. المتغيرات السرية
Settings → Variables and Secrets (النوع Secret):
- ADMIN_KEY : كلمة سر طويلة لك وحدك (لتوليد بطاقات التعبئة)
- PAYPAL_CLIENT_ID و PAYPAL_SECRET : من developer.paypal.com → Apps & Credentials
- PAYPAL_ENV : اكتب live عند البيع الحقيقي (بدونها يعمل وضع التجربة Sandbox)
- PAYPAL_WEBHOOK_ID : اختياري، للدفعات المعلقة. أنشئ Webhook على
  https://رابطك/api/paypal/webhook بالحدث PAYMENT.CAPTURE.COMPLETED

لا تضع أي مفتاح سري داخل GitHub أو في محادثة.

## 4. التجربة
ابدأ بوضع Sandbox واشتر بحساب تجريبي من PayPal. بعد نجاحها ضع مفاتيح Live و PAYPAL_ENV=live.

## بطاقات التعبئة
افتح https://رابطك/?admin=1 وأدخل ADMIN_KEY، اختر عدد الكوينات وعدد البطاقات. كل رمز يستعمل مرة واحدة.

## ملاحظات
- أي استرجاع مالي (Refund) من PayPal لا يخصم الكوينات تلقائيا.
- لا تسمح بتحويل الكوينات إلى مال.
- أحجار الشطرنج: يبدو أنها من مجموعة Colin M.L. Burnett (ترخيص BSD / CC BY-SA)، أبق هذا السطر.
