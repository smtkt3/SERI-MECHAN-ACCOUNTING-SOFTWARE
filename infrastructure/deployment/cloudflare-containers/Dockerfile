# Layer only the staging launcher on a prebuilt, reviewed country image.
ARG APP_IMAGE=scratch
FROM ${APP_IMAGE}
ARG APP_EDITION=MY
WORKDIR /app
COPY --chown=erp:erp start.mjs start-country.mjs profile.mjs verify-runtime.mjs ./
USER erp
RUN node verify-runtime.mjs "$APP_EDITION"
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node","start.mjs"]
