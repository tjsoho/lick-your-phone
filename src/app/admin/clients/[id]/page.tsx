import { getClient } from "@/server-actions/clients";
import { getStates } from "@/server-actions/states";
import { getAppUrl } from "@/lib/app-url";
import { getPinchLinkState } from "@/server-actions/pinch-link";
import ClientDetailView from "@/components/admin/ClientDetailView";
import { notFound } from "next/navigation";

export default async function ClientDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [{ data: client, error }, { data: states }, appUrl] = await Promise.all([
    getClient(id),
    getStates(),
    getAppUrl(),
  ]);

  if (error || !client) {
    notFound();
  }

  // Which Pinch customer this client's bank details go to, if staff or an
  // earlier submission has settled that. Never a reason for the page to fail.
  const pinchLink = await getPinchLinkState(client).catch(() => ({
    mode: "test" as const,
    customer: null,
    unreadable: true,
  }));

  return (
    <ClientDetailView
      client={client}
      states={states ?? []}
      appUrl={appUrl}
      pinchLink={pinchLink}
    />
  );
}
