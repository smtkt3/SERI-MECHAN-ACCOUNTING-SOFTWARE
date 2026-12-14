import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import {
  runWithAuthenticatedContext,
  type AuthenticatedFastifyRequest,
} from './authenticated-context';

@Injectable()
export class VerifiedWorkspaceContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const { authContext } = context.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    if (!authContext?.workspaceAuthenticator) return next.handle();
    return new Observable((subscriber) =>
      runWithAuthenticatedContext(authContext, () => next.handle().subscribe(subscriber)),
    );
  }
}
