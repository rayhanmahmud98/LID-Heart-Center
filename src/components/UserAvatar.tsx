import { useEffect, useState } from 'react';
import { getInitials } from '../shared/profileRules.ts';

export type AvatarSize = 'sm' | 'md' | 'lg' | 'xl';

const SIZE_CLASSES: Record<AvatarSize, string> = {
  sm: 'w-8 h-8 text-xs',
  md: 'w-10 h-10 text-sm',
  lg: 'w-16 h-16 text-lg',
  xl: 'w-24 h-24 text-2xl',
};

export function UserAvatar({
  name,
  photoUrl,
  size = 'md',
  className = '',
}: {
  name: string;
  photoUrl?: string | null;
  size?: AvatarSize;
  className?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [photoUrl]);

  const showImage = Boolean(photoUrl && !imgFailed);
  const initials = getInitials(name || 'User');

  return (
    <div
      className={`relative rounded-full overflow-hidden shrink-0 flex items-center justify-center font-semibold select-none border border-slate-200 bg-red-50 text-[#DC2626] ${SIZE_CLASSES[size]} ${className}`}
    >
      {showImage ? (
        <img
          src={photoUrl!}
          alt={`${name} profile photo`}
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover object-center"
        />
      ) : (
        <span aria-hidden="true">{initials}</span>
      )}
    </div>
  );
}
