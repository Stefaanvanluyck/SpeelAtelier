// ============================================================================
// beurtenkaart-webhook — Supabase Edge Function (Deno)
// ============================================================================
// Mollie-webhook voor online gekochte beurtenkaarten.
//  1. Haalt de betaling opnieuw op bij Mollie (vervalste webhooks hebben
//     dus geen effect).
//  2. Werkt beurtenkaart_aankopen.payment_status bij (conditioneel, zodat
//     herhaalde webhooks niets dubbel doen).
//  3. Bij 'paid': beurten toekennen via grant_beurtenkaart_aankoop()
//     (idempotent) + bevestigingsmail klant en melding beheerder.
//
// Secrets: MOLLIE_API_KEY, SMTP_* of EMAILJS_SHOP_TEMPLATE (bestaan al),
//          SHOP_ADMIN_EMAIL (adres voor de melding; optioneel)
// Deploy:  supabase functions deploy beurtenkaart-webhook --no-verify-jwt
// ============================================================================

import { escapeHtml, euro, type MailAttachment, mollie, sb, sendShopEmail } from "../_shared/shop.ts";
import { renderBeurtenkaartPdf } from "../_shared/beurtenkaart-pdf.ts";

const ADMIN_EMAIL = Deno.env.get("BEURTENKAART_ADMIN_EMAIL") ?? Deno.env.get("SHOP_ADMIN_EMAIL") ?? "";

const STATUS_MAP: Record<string, string> = {
    open: "pending",
    pending: "pending",
    authorized: "pending",
    paid: "paid",
    canceled: "cancelled",
    expired: "expired",
    failed: "failed",
};

async function readPaymentId(req: Request): Promise<string> {
    const raw = await req.text();
    if (raw.trimStart().startsWith("{")) {
        try {
            return String(JSON.parse(raw).id ?? "");
        } catch { /* val terug op form-data */ }
    }
    return new URLSearchParams(raw).get("id") ?? "";
}

Deno.serve(async (req: Request) => {
    if (req.method !== "POST") return new Response("nok", { status: 405 });

    try {
        const paymentId = await readPaymentId(req);
        if (!paymentId.startsWith("tr_")) return new Response("nok", { status: 400 });

        const { ok, data: payment } = await mollie(`/payments/${paymentId}`, { method: "GET" });
        if (!ok) {
            console.error("Mollie status check mislukt:", payment);
            return new Response("nok", { status: 502 });
        }

        const purchaseId = String(payment.metadata?.beurtenkaart_aankoop_id ?? "");
        if (!purchaseId) {
            // Niet voor ons bestemd.
            return new Response("ok", { status: 200 });
        }

        const { data: purchase, error } = await sb
            .from("beurtenkaart_aankopen")
            .select("*")
            .eq("id", purchaseId)
            .maybeSingle();
        if (error) throw error;
        if (!purchase) {
            console.error("Aankoop niet gevonden:", { purchaseId, paymentId });
            return new Response("ok", { status: 200 });
        }
        if (purchase.mollie_payment_id && purchase.mollie_payment_id !== paymentId) {
            console.error("Payment-ID hoort niet bij deze aankoop:", { purchaseId, paymentId });
            return new Response("ok", { status: 200 });
        }

        const current = String(purchase.payment_status);
        let next = STATUS_MAP[String(payment.status)] ?? current;

        // Bedrag controleren: verkeerd bedrag -> niet als betaald markeren.
        const amountOk = Math.abs(Number(payment.amount?.value) - Number(purchase.amount)) < 0.01 &&
            payment.amount?.currency === "EUR";
        if (next === "paid" && !amountOk) {
            console.error("Bedrag komt niet overeen:", { purchaseId, mollie: payment.amount, db: purchase.amount });
            next = "pending";
        }
        if (current === "paid") next = "paid"; // nooit terugzetten

        let becamePaid = false;
        if (next !== current) {
            const update: Record<string, unknown> = { payment_status: next, mollie_payment_id: paymentId };
            if (next === "paid") update.paid_at = new Date().toISOString();
            const { data: changed, error: updError } = await sb
                .from("beurtenkaart_aankopen")
                .update(update)
                .eq("id", purchaseId)
                .eq("payment_status", current) // conditioneel: geen dubbele verwerking
                .select("id");
            if (updError) throw updError;
            becamePaid = next === "paid" && (changed?.length ?? 0) > 0;
        }

        // Toekennen (ook opnieuw proberen als een vorige poging faalde).
        if (next === "paid" && !purchase.granted_at) {
            const { error: grantError } = await sb.rpc("grant_beurtenkaart_aankoop", { p_aankoop_id: purchaseId });
            if (grantError) {
                console.error("Beurten toekennen mislukt:", grantError);
                return new Response("nok", { status: 500 }); // Mollie probeert opnieuw
            }
        }

        if (becamePaid) {
            try {
                const { data: card } = await sb
                    .from("beurtenkaarten")
                    .select("aantal_starts")
                    .ilike("email", String(purchase.email).replace(/[\\%_]/g, "\\$&"))
                    .maybeSingle();
                const saldo = card?.aantal_starts ?? purchase.type;

                let attachments: MailAttachment[] = [];
                try {
                    const pdf = await renderBeurtenkaartPdf({
                        name: purchase.name,
                        email: purchase.email,
                        type: purchase.type,
                        amount: Number(purchase.amount),
                        purchasedAt: purchase.paid_at ?? new Date().toISOString(),
                        cardNumber: `BK-${String(purchase.id).slice(0, 8).toUpperCase()}`,
                    });
                    attachments = [{ filename: `beurtenkaart-${purchase.type}.pdf`, content: pdf }];
                } catch (err) {
                    console.error("PDF beurtenkaart maken mislukt (mail gaat zonder bijlage):", err);
                }

                await sendShopEmail(
                    purchase.email,
                    `Je ${purchase.type}-beurtenkaart is actief`,
                    `<p>Dag ${escapeHtml(purchase.name)},</p>` +
                        `<p>Bedankt voor je aankoop! Je <strong>${purchase.type}-beurtenkaart</strong> ` +
                        `(${euro(purchase.amount)}) is betaald en gekoppeld aan <strong>${escapeHtml(purchase.email)}</strong>.</p>` +
                        `<p>Je hebt nu <strong>${saldo} beurt(en)</strong> op je kaart.</p>` +
                        `<p>Kies bij je volgende inschrijving voor “Ik heb een beurtenkaart” en gebruik ` +
                        `hetzelfde e-mailadres.</p>` +
                        `<p>In de bijlage vind je je beurtenkaart om af te drukken en bij te houden.</p>` +
                        `<p>Tot binnenkort!<br>Juf Valerie</p>`,
                    ADMIN_EMAIL,
                    attachments,
                );
                if (ADMIN_EMAIL) {
                    await sendShopEmail(
                        ADMIN_EMAIL,
                        `Nieuwe online beurtenkaart: ${purchase.type} beurten – ${purchase.name}`,
                        `<p>${escapeHtml(purchase.name)} (${escapeHtml(purchase.email)}) kocht online een ` +
                            `<strong>${purchase.type}-beurtenkaart</strong> voor ${euro(purchase.amount)}.</p>` +
                            `<p>Nieuw saldo: ${saldo} beurt(en). Mollie: ${escapeHtml(paymentId)}</p>`,
                        purchase.email,
                    );
                }
            } catch (err) {
                console.error("Mail versturen mislukt (aankoop is wel verwerkt):", err);
            }
        }

        return new Response("ok", { status: 200 });
    } catch (err) {
        console.error("Onverwachte fout:", err);
        return new Response("nok", { status: 500 });
    }
});
