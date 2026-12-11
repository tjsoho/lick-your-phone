import { NextResponse, NextRequest } from "next/server";
import { createClient } from "./utils/server";

// Admin routes hidden from the dashboard (redirect to /admin). Add routes
// here to keep them reachable by URL but off the dashboard grid.
const HIDDEN_ADMIN_ROUTES: string[] = [];

/** Header used to hand the verified user down to the admin layout. */
const USER_EMAIL_HEADER = "x-admin-user-email";

/** Lets the admin layout tell which route it is wrapping. */
const PATHNAME_HEADER = "x-admin-pathname";

export async function middleware(request: NextRequest) {
    const pathname = request.nextUrl.pathname;

    // Always strip any inbound value first — a client could otherwise send
    // this header itself and make the layout believe it is signed in.
    const forwarded = new Headers(request.headers);
    forwarded.delete(USER_EMAIL_HEADER);
    forwarded.delete(PATHNAME_HEADER);
    forwarded.set(PATHNAME_HEADER, pathname);

    if (pathname.startsWith("/admin")) {
        // Redirect hidden admin routes to dashboard
        if (HIDDEN_ADMIN_ROUTES.includes(pathname)) {
            return NextResponse.redirect(new URL("/admin", request.url));
        }

        // Open without a session, by definition: somebody following an
        // invite or a password-reset link has no session yet, and the whole
        // point of the page is to give them one.
        if (
            pathname === "/admin/login" ||
            pathname === "/admin/set-password"
        ) {
            return NextResponse.next({ request: { headers: forwarded } });
        }

        const supabase = await createClient();
        const {
            data: { user },
        } = await supabase.auth.getUser();

        if (!user) {
            return NextResponse.redirect(new URL("/admin/login", request.url));
        }

        // Somebody on a temporary password goes nowhere until they have
        // chosen their own. The mark lives in `app_metadata`, which only the
        // server can write, and `getUser` reads it fresh from the auth server
        // rather than from a token that could be an hour stale.
        if (user.app_metadata?.must_change_password === true) {
            return NextResponse.redirect(
                new URL("/admin/set-password", request.url),
            );
        }

        // The session is verified here on every admin request, so the layout
        // can read the email off this header instead of making a second
        // round trip to the auth server on every navigation.
        if (user.email) forwarded.set(USER_EMAIL_HEADER, user.email);

        return NextResponse.next({ request: { headers: forwarded } });
    }

    return NextResponse.next({ request: { headers: forwarded } });
}

export const config = {
    matcher: ["/admin", "/admin/:path*"],
};
