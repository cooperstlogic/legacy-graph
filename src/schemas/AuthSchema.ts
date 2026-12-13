// src/schemas/AuthSchema.ts
import { z } from 'zod';

/** Roles, lowest first (SPECIFICATION.md §7.3). */
export const ROLES = ['viewer', 'editor', 'admin'] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

// A single user entry in /_meta/auth.yaml
export const AuthUserSchema = z.object({
    username: z.string().min(1),
    password_hash: z.string().min(1), // BCrypt hash
    // Absent in files written before roles: such users are admins (see userRole).
    role: RoleSchema.optional(),
    // Git commit email for this user's edits (default: <username>@legacygraph.local).
    email: z.string().email().optional(),
    // Bumped on a password or role change: tokens issued with another version are rejected.
    token_version: z.number().int().nonnegative().optional(),
});

// The auth config file structure
export const AuthConfigSchema = z.object({
    jwt_secret: z.string().min(32),  // Secret for signing JWTs
    session_expiry: z.string().default('24h'), // JWT expiry duration
    users: z.array(AuthUserSchema).min(1),
    // Let signed-out visitors browse read-only as guests, private people hidden (§6.14).
    guest_access: z.boolean().optional(),
});

export type AuthUser = z.infer<typeof AuthUserSchema>;
export type AuthConfig = z.infer<typeof AuthConfigSchema>;

/** A user's role. Users without one predate roles, when everyone could do everything. */
export function userRole(user: Pick<AuthUser, 'role'>): Role {
    return user.role ?? 'admin';
}

/** Whether `role` is at least `required`. */
export function roleAtLeast(role: Role, required: Role): boolean {
    return ROLES.indexOf(role) >= ROLES.indexOf(required);
}
