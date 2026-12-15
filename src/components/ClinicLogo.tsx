export const OFFICIAL_CLINIC_LOGO_URL =
  '/assets/aistudio/WhatsApp_Image_2026-11-02_at_13.22.53_897db060.jpeg';

export type ClinicLogoVariant = 'login' | 'sidebar' | 'header' | 'document';

interface ClinicLogoProps {
  variant?: ClinicLogoVariant;
  compact?: boolean;
  showWordmark?: boolean;
}

const FRAME_CLASSES: Record<ClinicLogoVariant, string> = {
  login: 'w-20 h-20 sm:w-24 sm:h-24 p-1.5 rounded-xl border border-slate-200 bg-white shadow-xs',
  sidebar: 'w-14 h-14 p-1 rounded-lg border border-slate-200 bg-white',
  header: 'w-11 h-11 p-1 rounded-lg border border-slate-200 bg-white',
  document: 'w-16 h-16 sm:w-20 sm:h-20 p-1 rounded-lg border border-slate-200 bg-white',
};

export function ClinicLogo({
  variant = 'sidebar',
  compact = false,
  showWordmark,
}: ClinicLogoProps) {
  const shouldShowWordmark = showWordmark ?? variant !== 'header';
  const frameClass = FRAME_CLASSES[variant];

  return (
    <div className="flex items-center gap-3 shrink-0">
      <div className={`${frameClass} flex items-center justify-center shrink-0`}>
        <img
          src={OFFICIAL_CLINIC_LOGO_URL}
          alt="LID Heart Center Official Logo"
          className="w-full h-full object-contain select-none"
        />
      </div>
      {shouldShowWordmark && (
        <div className="min-w-0">
          <div
            className={`font-display font-bold text-slate-900 tracking-tight leading-tight whitespace-nowrap ${
              variant === 'login' ? 'text-base sm:text-lg' : 'text-sm'
            }`}
          >
            LID Heart Center
          </div>
          {!compact && (
            <div className="text-[11px] text-slate-500 leading-tight whitespace-nowrap mt-0.5">
              {variant === 'login'
                ? 'Chattogram · Official Clinic ERP'
                : 'Chattogram · Clinic ERP'}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface PrintClinicLetterheadProps {
  documentTitle: string;
  subtitle?: string;
  clinicName?: string;
  clinicAddress?: string;
  clinicPhone?: string;
  rightMeta?: string;
  className?: string;
}

export function PrintClinicLetterhead({
  documentTitle,
  subtitle,
  clinicName = 'LID Heart Center',
  clinicAddress = 'Nawab Sirajuddaula Road, Chattogram, Bangladesh',
  clinicPhone,
  rightMeta,
  className = '',
}: PrintClinicLetterheadProps) {
  return (
    <div
      className={`items-center justify-between gap-4 border-b-2 border-[#DC2626] pb-3.5 ${className}`}
    >
      <div className="flex items-center gap-3.5 min-w-0">
        <div className="w-16 h-16 p-1 rounded-lg border border-slate-200 bg-white flex items-center justify-center shrink-0">
          <img
            src={OFFICIAL_CLINIC_LOGO_URL}
            alt="LID Heart Center Official Logo"
            className="w-full h-full object-contain select-none"
          />
        </div>
        <div className="min-w-0">
          <div className="font-display text-lg font-bold text-[#DC2626] leading-tight">
            {clinicName}
          </div>
          <div className="text-xs text-slate-600 mt-0.5">{clinicAddress}</div>
          {clinicPhone && <div className="text-xs text-slate-600">Phone: {clinicPhone}</div>}
        </div>
      </div>
      <div className="text-right shrink-0">
        <div className="text-xs font-bold uppercase tracking-wide text-slate-900">
          {documentTitle}
        </div>
        {subtitle && <div className="text-[11px] text-slate-600 mt-0.5">{subtitle}</div>}
        {rightMeta && <div className="text-[11px] font-mono text-slate-500 mt-0.5">{rightMeta}</div>}
      </div>
    </div>
  );
}
