// Vercel serverless function: server-side proxy to Safaricom Daraja (no CORS problem here).
// Credentials come from Vercel env vars if set (recommended), else from the request body.
// Env vars (optional): MPESA_CONSUMER_KEY, MPESA_CONSUMER_SECRET, MPESA_SHORTCODE, MPESA_PASSKEY, MPESA_ENV, MPESA_CALLBACK_URL
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const e = process.env;
    const env = e.MPESA_ENV || b.env || 'sandbox';
    const key = e.MPESA_CONSUMER_KEY || b.consumerKey;
    const secret = e.MPESA_CONSUMER_SECRET || b.consumerSecret;
    const shortcode = e.MPESA_SHORTCODE || b.shortcode;
    const passkey = e.MPESA_PASSKEY || b.passkey;
    const callback = e.MPESA_CALLBACK_URL || b.callbackUrl || 'https://example.com/stk-callback';
    if (!key || !secret || !shortcode || !passkey) return res.status(400).json({ error: 'Missing M-Pesa credentials' });
    const base = (env === 'live' || env === 'production') ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';

    const tr = await fetch(base + '/oauth/v1/generate?grant_type=client_credentials', {
      headers: { Authorization: 'Basic ' + Buffer.from(key + ':' + secret).toString('base64') }
    });
    const tj = await tr.json().catch(() => ({}));
    if (!tj.access_token) return res.status(502).json({ error: 'Safaricom rejected the consumer key/secret (' + tr.status + ')' });
    const auth = { Authorization: 'Bearer ' + tj.access_token, 'Content-Type': 'application/json' };

    if (b.action === 'test') return res.status(200).json({ ok: true, env });

    const ts = new Date(Date.now() + 3 * 3600e3).toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const password = Buffer.from(shortcode + passkey + ts).toString('base64');

    if (b.action === 'status') {
      const r = await fetch(base + '/mpesa/stkpushquery/v1/query', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ BusinessShortCode: shortcode, Password: password, Timestamp: ts, CheckoutRequestID: b.cid })
      });
      const j = await r.json().catch(() => ({}));
      if (j.errorCode === '500.001.1001') return res.status(200).json({ status: 'pending' }); // still processing
      if (j.ResultCode === undefined) return res.status(200).json({ status: 'pending', note: j.errorMessage || '' });
      const code = String(j.ResultCode);
      if (code === '0') return res.status(200).json({ status: 'paid' });
      if (code === '1032') return res.status(200).json({ status: 'cancelled' });
      return res.status(200).json({ status: 'failed', desc: j.ResultDesc || 'The payment did not go through.' });
    }

    let phone = String(b.phone || '').replace(/[\s+-]/g, '');
    if (/^0/.test(phone)) phone = '254' + phone.slice(1);
    else if (/^[71]\d{8}$/.test(phone)) phone = '254' + phone;
    const amount = Math.round(Number(b.amount));
    if (!/^254[71]\d{8}$/.test(phone)) return res.status(400).json({ error: 'Invalid phone number' });
    if (!(amount > 0)) return res.status(400).json({ error: 'Invalid amount' });

    const r = await fetch(base + '/mpesa/stkpush/v1/processrequest', {
      method: 'POST', headers: auth,
      body: JSON.stringify({
        BusinessShortCode: shortcode, Password: password, Timestamp: ts,
        TransactionType: 'CustomerPayBillOnline', Amount: amount,
        PartyA: phone, PartyB: shortcode, PhoneNumber: phone, CallBackURL: callback,
        AccountReference: String(b.accountRef || 'Rent').slice(0, 12),
        TransactionDesc: String(b.desc || 'Rent').slice(0, 13)
      })
    });
    const j = await r.json().catch(() => ({}));
    if (j.ResponseCode === '0') return res.status(200).json({ cid: j.CheckoutRequestID, message: j.CustomerMessage });
    return res.status(502).json({ error: j.errorMessage || j.ResponseDescription || 'Safaricom did not accept the request' });
  } catch (err) {
    return res.status(500).json({ error: String(err && err.message || err) });
  }
};
