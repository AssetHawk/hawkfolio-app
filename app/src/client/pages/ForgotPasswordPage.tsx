import React, { useCallback, useState } from 'react';
import { sendResetPasswordToken } from 'modelence/client';
import { Button } from '@/client/components/ui/Button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/client/components/ui/Card';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';
import { Link } from 'react-router-dom';
import Page from '@/client/components/Page';
import { AuthNotice } from '@/client/components/auth/AuthNotice';

/**
 * Step one of password recovery: ask for the email, send the link.
 *
 * Previously missing entirely — the "Forgot your password?" link was commented
 * out and there was no route behind it, so a locked-out subscriber had no way
 * back into an account holding their financial history.
 */
export default function ForgotPasswordPage() {
  return (
    <Page seo={{ title: 'Reset your password', noindex: true }}>
      <div className="flex items-center justify-center min-h-full">
        <ForgotPasswordForm />
      </div>
    </Page>
  );
}

function ForgotPasswordForm() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const handleSubmit = useCallback(async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email'));

    setError(null);
    setIsPending(true);
    try {
      await sendResetPasswordToken({ email });
      setSent(true);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setIsPending(false);
    }
  }, []);

  if (sent) {
    return (
      <Card className="w-full max-w-sm mx-auto bg-navy text-bone">
        <CardHeader className="text-center">
          <CardTitle className="text-xl">Check your email</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/*
            Phrased as "if an account exists" on purpose. Confirming that an
            address is registered would turn this form into a free membership
            oracle for anyone assembling a list of crypto holders to phish.
          */}
          <p className="text-center text-mute">
            If an account exists for that address, a reset link is on its way. The link expires in
            one hour.
          </p>
          <Link to="/login" className="block">
            <Button variant="outline" className="w-full">
              Back to sign in
            </Button>
          </Link>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-sm mx-auto bg-navy text-bone">
      <CardHeader className="text-center">
        <CardTitle className="text-xl">Reset your password</CardTitle>
      </CardHeader>

      <CardContent>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <div>
            <Label htmlFor="email" className="block mb-2">
              Email
            </Label>
            <Input type="email" name="email" id="email" autoComplete="email" required />
          </div>

          {error && <AuthNotice tone="error">{error}</AuthNotice>}

          <Button className="w-full" type="submit" disabled={isPending}>
            {isPending ? 'Sending…' : 'Send reset link'}
          </Button>
        </form>
      </CardContent>

      <CardFooter className="justify-center">
        <p className="text-center text-sm text-mute">
          Remembered it?{' '}
          <Link to="/login" className="text-bone underline hover:no-underline font-medium">
            Sign in
          </Link>
        </p>
      </CardFooter>
    </Card>
  );
}
