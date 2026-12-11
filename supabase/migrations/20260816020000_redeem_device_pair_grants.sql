-- Lock redeem_device_pair the same way as CAS RPCs: Edge service_role only.

revoke all on function public.redeem_device_pair(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.redeem_device_pair(uuid, text, text, text, text) to service_role;
