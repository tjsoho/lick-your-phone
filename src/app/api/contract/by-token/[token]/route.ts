import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/utils/server";
import { generateNoAgreementPdf } from "@/lib/pdf";

/**
 * THE SIGNED CONTRACT, BY PORTAL TOKEN.
 *
 * `/api/contract/[id]` needs the document's own id, which only the response to
 * the signing action carries. A client who signed yesterday — or who signed a
 * moment ago and was carried on to payment — has no way to name that id, but
 * they do still hold their portal link. This resolves the latest contract for
 * that token, so the signed agreement has one address that keeps working.
 */
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  /**
   * HAND BACK A FILE EVEN WHEN THERE IS NO CONTRACT.
   *
   * Only the automation asks for this. It fetches the agreement as a file
   * before it emails the client, and a 404 there stopped the whole run: no
   * email to the client, no word to sales. With the flag it gets one page
   * saying no copy is held, and carries on.
   *
   * The link a client is given never carries the flag, so on their screen a
   * missing contract is still a plain "not signed yet".
   */
  const allowEmpty = request.nextUrl.searchParams.get("allow_empty") === "1";

  const supabase = await createClient();

  const { data: proposal, error: proposalErr } = await supabase
    .from("proposals")
    .select(
      `id,
       client:clients!client_id ( name, logo_url ),
       venue:venues!venue_id ( name, logo_url )`,
    )
    .eq("token", token)
    .single();

  if (proposalErr || !proposal) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { data: doc } = await supabase
    .from("documents")
    .select("file_url, created_at")
    .eq("proposal_id", proposal.id)
    .eq("type", "contract")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!doc?.file_url) {
    if (!allowEmpty) {
      return NextResponse.json(
        { error: "No signed contract yet." },
        { status: 404 },
      );
    }

    type Party = { name: string; logo_url: string | null } | null;
    const client = proposal.client as unknown as Party;
    const venue = proposal.venue as unknown as Party;
    const pdf = await generateNoAgreementPdf({
      venueName: venue?.name ?? null,
      clientName: client?.name ?? null,
      generatedAt: new Date().toISOString(),
      // The same choice the contract makes: the venue's logo, else the client's.
      clientLogoUrl: venue?.logo_url ?? client?.logo_url ?? null,
    });

    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition":
          'attachment; filename="lickyourphone-signed-agreement-not-on-file.pdf"',
        "Cache-Control": "no-store",
      },
    });
  }

  return NextResponse.redirect(doc.file_url);
}
