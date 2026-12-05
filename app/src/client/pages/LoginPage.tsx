import React, { useCallback, useState } from 'react';
import { loginWithPassword, resendEmailVerification } from 'modelence/client';
import { Button } from '@/client/components/ui/Button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/client/components/ui/Card';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';
import { Link } from 'react-router-dom';
import Page from '@/client/components/Page';
import { AuthNotice } from '@/client/components/auth/AuthNotice';

export default function LoginPage() {
  return (
    <Page seo={{ title: 'Sign in', noindex: true }}>
      <div className="flex items-center justify-center min-h-full">
        <LoginForm />
      </div>
    </Page>
  );
}

/**
 * The server's own wording for an unverified account. Matched so the form can
 * offer to resend the email instead of leaving the user at a dead end — it is
 * the one login failure with a self-service fix.
 */
const UNVERIFIED = /hasn't been verified/i;

function LoginForm() {
  const [error, setError] = useState<string | null>(null);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [resent, setResent] = useState(false);

  const handleSubmit = useCallback(async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const email = String(formData.get('email'));
    const password = String(formData.get('password'));

    setError(null);
    setUnverifiedEmail(null);
    setResent(false);
    setIsPending(true);
    try {
      await loginWithPassword({ email, password });
    } catch (caught) {
      /*
       * Shown verbatim. The server answers a wrong password and an unknown
       * address with the same "Incorrect email/password combination", so
       * echoing it cannot leak whether an account exists — while rewording it
       * here would risk inventing a message that does.
       */
      const message = (caught as Error).message;
      setError(message);
      if (UNVERIFIED.test(message)) setUnverifiedEmail(email);
    } finally {
      setIsPending(false);
    }
  }, []);

  const handleResend = useCallback(async () => {
    if (!unverifiedEmail) return;
    // Reports success either way: the endpoint answers generically on purpose,
    // so that it can't be used to test which addresses are registered.
    await resendEmailVerification({ email: unverifiedEmail }).catch(() => {});
    setResent(true);
  }, [unverifiedEmail]);

  return (
    <Card className="w-full max-w-sm mx-auto bg-navy">
      <CardHeader className="text-center">
        <CardTitle className="text-xl">Sign in to your account</CardTitle>
      </CardHeader>

      <CardContent className="space-y-6">
        <form className="space-y-4" onSubmit={handleSubmit}>
          <div>
            <Label htmlFor="email" className="block mb-2">
              Email
            </Label>
            <Input type="email" name="email" id="email" autoComplete="email" required />
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <Label htmlFor="password">Password</Label>
              <Link
                to="/forgot-password"
                className="text-sm text-gold transition-colors hover:text-gold-glow"
              >
                Forgot your password?
              </Link>
            </div>
            <Input
              type="password"
              name="password"
              id="password"
              autoComplete="current-password"
              required
            />
          </div>

          {error && (
            <AuthNotice tone="error">
              <p>{error}</p>
              {unverifiedEmail && !resent && (
                <button
                  type="button"
                  onClick={handleResend}
                  className="font-medium text-gold underline underline-offset-2 transition-colors hover:text-gold-glow"
                >
                  Resend the verification email
                </button>
              )}
              {resent && <p className="text-bone-dim">Verification email sent.</p>}
            </AuthNotice>
          )}

          <Button className="w-full" type="submit" disabled={isPending}>
            {isPending ? 'Signing in…' : 'Login'}
          </Button>
        </form>
      </CardContent>

      <CardFooter className="justify-center">
        <p className="text-center text-sm text-mute">
          Don't have an account?{' '}
          <Link to="/signup" className="text-bone underline hover:no-underline font-medium">
            Sign up
          </Link>
        </p>
      </CardFooter>
    </Card>
  );
}
