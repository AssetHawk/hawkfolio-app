import React, { useCallback, useState } from 'react';
import { resetPassword, useSession } from 'modelence/client';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@/client/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/client/components/ui/Card';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';
import Page from '@/client/components/Page';
import { AuthNotice } from '@/client/components/auth/AuthNotice';
import { checkPassword, MIN_PASSWORD_LENGTH, PASSWORD_RULE } from '@/shared/passwordPolicy';

/**
 * Step two of password recovery: choose the new password.
 *
 * The user arrives here by redirect from `/api/_internal/auth/reset-password`,
 * which validates the emailed token and puts it in an **httpOnly cookie**. That
 * is why nothing here reads a token: it is deliberately not visible to
 * JavaScript, so it can't leak through the URL bar, browser history, a referrer
 * header, or an XSS payload. `resetPassword` sends only the new password and
 * the server pairs it with the cookie.
 */
export default function ResetPasswordPage() {
  return (
    <Page seo={{ title: 'Choose a new password', noindex: true }}>
      <div className="flex items-center justify-center min-h-full">
        <ResetPasswordForm />
      </div>
    </Page>
  );
}

function ResetPasswordForm() {
  const [searchParams] = useSearchParams();
  const { user } = useSession();
  const [done, setDone] = useState(false);
  const [isPending, setIsPending] = useState(false);

  /*
   * The landing route redirects here with `?status=error&message=…` when the
   * token is expired or already spent. Read as the initial error so an expired
   * link explains itself instead of failing only after the form is filled in.
   */
  const [error, setError] = useState<string | null>(
    searchParams.get('status') === 'error'
      ? searchParams.get('message') || 'This reset link is invalid or has expired.'
      : null
  );

  const handleSubmit = useCallback(async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const password = String(formData.get('password'));
    const confirmPassword = String(formData.get('confirmPassword'));

    setError(null);
    if (password !== confirmPassword) return setError('Passwords do not match');

    // Same policy as signup — a reset must not be a way around it.
    const rejection = checkPassword(password);
    if (rejection) return setError(rejection);

    setIsPending(true);
    try {
      await resetPassword({ password });
      setDone(true);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setIsPending(false);
    }
  }, []);

  if (done) {
    return (
      <Card className="w-full max-w-sm mx-auto bg-navy text-bone">
        <CardHeader className="text-center">
          <CardTitle className="text-xl">Password updated</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-center text-mute">
            Your password has been changed and every other session has been signed out.
          </p>
          <Link to="/login" className="block">
            <Button className="w-full">Sign in</Button>
          </Link>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-sm mx-auto bg-navy text-bone">
      <CardHeader className="text-center">
        <CardTitle className="text-xl">Choose a new password</CardTitle>
      </CardHeader>

      <CardContent>
        {/*
          Opening the emailed link in a browser you are already signed into is
          the common case, so say plainly what is about to happen rather than
          letting someone assume the form applies to the session they can see.
          The account being changed is decided by the token in the cookie, and
          the two are not necessarily the same one.
        */}
        {user && (
          <AuthNotice tone="info" className="mb-4">
            <p>
              You're signed in as {user.handle}. This form changes the password for whichever
              account the reset link was issued to, and signs you out afterwards.
            </p>
          </AuthNotice>
        )}

        <form className="space-y-4" onSubmit={handleSubmit}>
          <div>
            <Label htmlFor="password" className="block mb-2">
              New password
            </Label>
            <Input
              type="password"
              name="password"
              id="password"
              autoComplete="new-password"
              aria-describedby="password-rule"
              minLength={MIN_PASSWORD_LENGTH}
              required
            />
            <p id="password-rule" className="mt-1.5 text-xs leading-relaxed text-mute">
              {PASSWORD_RULE}
            </p>
          </div>

          <div>
            <Label htmlFor="confirm-password" className="block mb-2">
              Confirm new password
            </Label>
            <Input
              type="password"
              name="confirmPassword"
              id="confirm-password"
              autoComplete="new-password"
              required
            />
          </div>

          {error && (
            <AuthNotice tone="error">
              <p>{error}</p>
              <Link
                to="/forgot-password"
                className="font-medium text-gold underline underline-offset-2 transition-colors hover:text-gold-glow"
              >
                Request a new link
              </Link>
            </AuthNotice>
          )}

          <Button className="w-full" type="submit" disabled={isPending}>
            {isPending ? 'Updating…' : 'Update password'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
