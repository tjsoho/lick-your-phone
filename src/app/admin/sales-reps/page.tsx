import { listSalesRepsWithProposals } from "@/server-actions/sales-reps";
import SalesRepsPanel from "@/components/admin/SalesRepsPanel";

export const dynamic = "force-dynamic";

export default async function SalesRepsPage() {
  const { data: reps, currentUserId, error } = await listSalesRepsWithProposals();

  return (
    <div className="mx-auto max-w-[64rem]">
      <header className="animate-rise mb-6">
        <div className="flex items-center gap-3">
          <span className="h-px w-7 bg-lyp-cherry/30" />
          <span className="font-body text-[10px] font-medium uppercase tracking-[0.32em] text-lyp-cherry/70">
            Team
          </span>
        </div>
        <h1 className="mt-3 font-heading text-[28px] font-bold leading-[1.05] tracking-[-0.03em] text-lyp-black">
          Sales Reps
        </h1>
        <p className="mt-2.5 max-w-[36rem] font-body text-[13px] leading-relaxed text-[#6B5A5A]">
          Who looks after which proposals. Click a number to see the proposals
          behind it. Add a rep here and you get a temporary password and an
          email to send them.
        </p>
      </header>

      <div className="animate-rise" style={{ animationDelay: "80ms" }}>
        <SalesRepsPanel
          reps={reps}
          loadError={error}
          currentUserId={currentUserId}
        />
      </div>
    </div>
  );
}
