# Layer only the staging launcher on a prebuilt, reviewed subscribers/Dockerfile image.
ARG APP_IMAGE=scratch
FROM ${APP_IMAGE}
WORKDIR /app
COPY --chown=erp:erp start.mjs profile.mjs verify-runtime.mjs ./
USER erp
RUN node verify-runtime.mjs
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node","start.mjs"]
