import { HeartPulse } from 'lucide-react';

export function ClinicLogo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5 shrink-0">
      <div className="w-9 h-9 rounded-lg bg-[#DC2626] text-white flex items-center justify-center shrink-0">
        <HeartPulse className="w-5 h-5" aria-hidden="true" />
      </div>
      <div className="min-w-0">
        <div className="font-display font-bold text-slate-900 tracking-tight text-sm leading-tight whitespace-nowrap">
          LID Heart Center
        </div>
        {!compact && (
          <div className="text-[11px] text-slate-500 leading-tight whitespace-nowrap">
            Chattogram · EECP Clinic ERP
          </div>
        )}
      </div>
    </div>
  );
}
