import type { User } from "../types";

export interface UserBadgeProps {
  user: User;
}

export function UserBadge({ user }: UserBadgeProps) {
  return (
    <span className="user-badge" data-testid="user-badge">
      {user.name}
    </span>
  );
}
