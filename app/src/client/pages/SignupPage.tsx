import React, { useCallback, useState } from 'react';
import { signupWithPassword } from 'modelence/client';
import { Button } from '@/client/components/ui/Button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/client/components/ui/Card';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';
import { Link } from 'react-router-dom';
import Page from '@/client/components/Page';
import { AuthNotice } from '@/client/components/auth/AuthNotice';
import { checkPassword, MIN_PASSWORD_LENGTH, PASSWORD_RULE } from '@/shared/passwordPolicy';

export default function SignupPage() {
  return (
    <Page seo={{ title: 'Sign up', noindex: true }}>
      <div className="flex items-center justify-center min-h-full">
        <SignupForm />
      </div>
    </Page>
  );
}

function SignupForm() {
  const [signedUpEmail, setSignedUpEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const handleSubmit = useCallback(async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);

    const email = String(formData.get('email'));
    const password = String(formData.get('password'));
    const confirmPassword = String(formData.get('confirmPassword'));

    setError(null);

    if (password !== confirmPassword) {
      return setError('Passwords do not match');
    }

    /*
     * Checked here only to save a round trip and to keep the message next to
     * the field. `validateSignup` enforces the same rule server-side, from the
     * same module — a client that skips this still gets rejected.
     */
    const rejection = checkPassword(password, email);
    if (rejection) return setError(rejection);

    setIsPending(true);
    try {
      await signupWithPassword({ email, password });
      setSignedUpEmail(email);
    } catch (caught) {
      // Previously swallowed into `console.error`, which made every server-side
      // rejection look like a dead button.
      setError((caught as Error).message);
    } finally {
      setIsPending(false);
    }
  }, []);

  if (signedUpEmail) {
    return (
      <Card className="w-full max-w-sm mx-auto bg-navy text-bone">
        <CardHeader className="text-center">
          <CardTitle className="text-xl">Check your email</CardTitle>
        </CardHeader>

        <CardContent className="flex flex-col items-center gap-4">
          {/*
            This screen used to say "created successfully" and offer a sign-in
            button, but verification is mandatory before the first login — so
            that button led straight to a refusal. Say what actually has to
            happen next.
          */}
          <p className="text-center text-mute">
            We sent a verification link to{' '}
            <span className="font-medium text-bone">{signedUpEmail}</span>. Open it to activate
            your account, then sign in.
          </p>
          <Link to="/login" className="w-full">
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
        <CardTitle className="text-xl">
          Create an account
        </CardTitle>
      </CardHeader>
      
      <CardContent className="space-y-6">
        <form className="space-y-4" onSubmit={handleSubmit}>
          <div>
            <Label htmlFor="email" className="block mb-2">
              Email
            </Label>
            <Input 
              type="email" 
              name="email" 
              id="email" 
              required
            />
          </div>
          
          <div>
            <Label htmlFor="password" className="block mb-2">
              Password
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
              Confirm password
            </Label>
            <Input
              type="password"
              name="confirmPassword"
              id="confirm-password"
              autoComplete="new-password"
              required
            />
          </div>

          <div className="flex items-start">
            <div className="flex items-center h-5">
              <input
                id="consent-terms"
                type="checkbox"
                name="consent-terms"
                className="w-4 h-4 rounded border border-line bg-navy-light accent-gold"
                required
              />
            </div>
            <div className="ml-3 text-sm">
              <Label htmlFor="consent-terms" className="text-mute">
                I accept the{' '}
                <a className="font-medium text-gold transition-colors hover:text-gold-glow" href="/terms" target="_blank" rel="noopener noreferrer">terms of service</a>
                {' '}and the{' '}
                <a className="font-medium text-gold transition-colors hover:text-gold-glow" href="/privacy" target="_blank" rel="noopener noreferrer">privacy policy</a>
              </Label>
            </div>
          </div>

          {error && <AuthNotice tone="error">{error}</AuthNotice>}

          <Button className="w-full" type="submit" disabled={isPending}>
            {isPending ? 'Creating account…' : 'Create account'}
          </Button>
        </form>
      </CardContent>

      <CardFooter className="justify-center">
        <p className="text-center text-sm text-mute">
          Already have an account?{' '}
          <Link
            to="/login"
            className="text-bone underline hover:no-underline font-medium"
          >
            Sign in here
          </Link>
        </p>
      </CardFooter>
    </Card>
  );
}
