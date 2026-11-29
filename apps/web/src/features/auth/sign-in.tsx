'use client';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowRight, BookOpenCheck } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { session } from '@/shared/api';
import { Failure, Notice } from '@/shared/ui';

const credentials = z.object({
  email: z.email({ error: 'Enter a valid email address.' }),
  password: z.string().min(1, 'Enter your password.'),
});
export function SignIn({ returnTo, expired }: { returnTo: string; expired: boolean }) {
  const { register, handleSubmit, formState, resetField } = useForm<z.input<typeof credentials>>({
    resolver: zodResolver(credentials),
  });
  const [error, setError] = useState<unknown>();
  const submit = handleSubmit(async (values) => {
    setError(undefined);
    try {
      await session('', { action: 'signin', ...values });
      if ('BroadcastChannel' in window) {
        const channel = new BroadcastChannel('erp-session');
        channel.postMessage('changed');
        channel.close();
      }
      window.location.replace(returnTo);
    } catch (issue) {
      setError(issue);
      resetField('password');
    }
  });
  return (
    <main className="sign-in">
      <section className="signin-brand">
        <div className="brand-icon">
          <BookOpenCheck aria-hidden="true" />
        </div>
        <div>
          <strong>Seri Mechan</strong>
          <span>Accounting workspace</span>
        </div>
      </section>
      <form
        className="signin-form panel"
        onSubmit={(event) => void submit(event)}
        aria-label="Sign in"
        noValidate
      >
        <h1>Sign in</h1>
        <p>Use your accounting workspace account.</p>
        {expired && <Notice title="Sign in again to continue" tone="warning" />}
        {Boolean(error) && <Failure error={error} />}
        <label>
          Email address
          <input
            {...register('email')}
            type="email"
            autoComplete="username"
            aria-invalid={!!formState.errors.email}
          />
        </label>
        {formState.errors.email && (
          <span className="field-error" role="alert">
            {formState.errors.email.message}
          </span>
        )}
        <label>
          Password
          <input
            {...register('password')}
            type="password"
            autoComplete="current-password"
            aria-invalid={!!formState.errors.password}
          />
        </label>
        {formState.errors.password && (
          <span className="field-error" role="alert">
            {formState.errors.password.message}
          </span>
        )}
        <Button type="submit" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? 'Signing in…' : 'Sign in'}
          <ArrowRight size={16} />
        </Button>
      </form>
    </main>
  );
}
