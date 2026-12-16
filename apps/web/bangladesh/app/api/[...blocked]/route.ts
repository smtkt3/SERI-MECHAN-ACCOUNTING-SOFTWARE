// No accounting gateway on 4868, even if a component attempts a direct request.
function blocked() {
  return Response.json(
    { status: 403, code: 'BD_UI_TEST_ONLY' },
    { status: 403, headers: { 'Cache-Control': 'no-store' } },
  );
}
export { blocked as GET, blocked as POST, blocked as PUT, blocked as PATCH, blocked as DELETE };
