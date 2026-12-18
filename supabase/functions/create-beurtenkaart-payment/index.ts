// ============================================================================
// create-beurtenkaart-payment — Supabase Edge Function (Deno)
// ============================================================================
// Online aankoop van een 5- of 10-beurtenkaart via Mollie.
// Prijs wordt HIER bepaald; de browser stuurt enkel het type.
//
// Aanroep (index.html):
//   sb.functions.invoke("create-beurtenkaart-payment", { body: { name, email, type } })
// Antwoord: { checkoutUrl, purchaseId }
//
// Status na terugkeer van Mollie:
//   invoke(..., { body: { action: "status", id, token } }) -> { type, status, granted }
//
// Secrets: MOLLIE_API_KEY, BASE_URL (bestaan al)
// Deploy:  supabase functions deploy create-beurtenkaart-payment
// ============================================================================

import { BASE_URL, corsHeaders, EMAIL_REGEX, json, mollie, sb, SUPABASE_URL } from "../_shared/shop.ts";

// Prijzen — houd gelijk met index.html en admin.html.
const BEURTENKAART_PRICES: Record<number, number> = { 5: 90, 10: 170 };

const MAX_PER_EMAIL_PER_HOUR = 5;
const MAX_GLOBAL_PER_HOUR = 60;

Deno.serve(async (req: Request) => {
    const headers = corsHeaders(req);
    if (req.method === "OPTIONS") return new Response("ok", { headers });
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, headers);

    try {
        let body: Record<string, unknown>;
        try {
            body = await req.json();
        } catch {
            return json({ error: "Ongeldige JSON." }, 400, headers);
        }

        // Statusopvraging na terugkeer van Mollie: { action: "status", id, token }
        if (body.action === "status") {
            const id = String(body.id ?? "");
            const token = String(body.token ?? "");
            const uuid = /^[0-9a-f-]{36}$/i;
            if (!uuid.test(id) || !uuid.test(token)) {
                return json({ error: "Ongeldige aanvraag." }, 400, headers);
            }
            const { data, error } = await sb
                .from("beurtenkaart_aankopen")
                .select("type, payment_status, granted_at")
                .eq("id", id)
                .eq("public_token", token)
                .maybeSingle();
            if (error) throw error;
            if (!data) return json({ error: "Niet gevonden." }, 404, headers);
            return json({
                type: data.type,
                status: data.payment_status,
                granted: Boolean(data.granted_at),
            }, 200, headers);
        }

        const name = String(body.name ?? "").trim();
        const email = String(body.email ?? "").trim().toLowerCase();
        const type = Number(body.type);
        const amount = BEURTENKAART_PRICES[type];

        if (!name || name.length > 100) {
            return json({ error: "Naam ontbreekt of is te lang." }, 400, headers);
        }
        if (!EMAIL_REGEX.test(email) || email.length > 254) {
            return json({ error: "Ongeldig e-mailadres." }, 400, headers);
        }
        if (!amount) {
            return json({ error: "Ongeldige beurtenkaart." }, 400, headers);
        }

        // Eenvoudige flood-bescherming
        const since = new Date(Date.now() - 3600_000).toISOString();
        const [perEmail, global] = await Promise.all([
            sb.from("beurtenkaart_aankopen").select("id", { count: "exact", head: true })
                .eq("email", email).gte("created_at", since),
            sb.from("beurtenkaart_aankopen").select("id", { count: "exact", head: true })
                .gte("created_at", since),
        ]);
        if (perEmail.error || global.error) throw perEmail.error ?? global.error;
        if ((perEmail.count ?? 0) >= MAX_PER_EMAIL_PER_HOUR || (global.count ?? 0) >= MAX_GLOBAL_PER_HOUR) {
            return json({ error: "Te veel aanvragen. Probeer later opnieuw." }, 429, headers);
        }

        const { data: purchase, error: insertError } = await sb
            .from("beurtenkaart_aankopen")
            .insert({ name, email, type, amount })
            .select("id, public_token")
            .single();
        if (insertError || !purchase) {
            console.error("Insert aankoop mislukt:", insertError);
            return json({ error: "De aankoop kon niet worden opgeslagen." }, 500, headers);
        }

        const { ok, data } = await mollie("/payments", {
            method: "POST",
            body: JSON.stringify({
                amount: { currency: "EUR", value: amount.toFixed(2) },
                description: `${type}-beurtenkaart Speelatelier – ${name}`.slice(0, 255),
                redirectUrl:
                    `${BASE_URL}/index.html?beurtenkaart=return&aankoop=${purchase.id}&token=${purchase.public_token}#beurtenkaarten`,
                webhookUrl: `${SUPABASE_URL}/functions/v1/beurtenkaart-webhook`,
                metadata: { beurtenkaart_aankoop_id: purchase.id },
            }),
        });

        const checkoutUrl = String(data?._links?.checkout?.href ?? "");
        if (!ok || !data?.id || !checkoutUrl) {
            console.error("Mollie-fout:", data);
            await sb.from("beurtenkaart_aankopen").update({ payment_status: "failed" }).eq("id", purchase.id);
            return json({ error: "De betaalpagina kon niet worden aangemaakt. Probeer opnieuw." }, 502, headers);
        }

        await sb.from("beurtenkaart_aankopen").update({ mollie_payment_id: data.id }).eq("id", purchase.id);

        return json({ checkoutUrl, purchaseId: purchase.id }, 200, headers);
    } catch (err) {
        console.error("Onverwachte fout:", err);
        return json({ error: "Er ging iets mis. Probeer later opnieuw." }, 500, headers);
    }
});
