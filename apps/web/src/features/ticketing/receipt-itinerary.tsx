'use client';

import { receiptRoute, type TicketReceiptOptions } from '@erp/contracts';
import { SearchSelect } from '@/shared/search-select';
import { input } from './entry-field';
import { receiptCarrier } from './receipt-carrier';

type Entry = Pick<TicketReceiptOptions['routes'][number], 'id' | 'code' | 'name'>;

export function sourceChoices(values: readonly Entry[]) {
  return values.map(({ id, name, code }) => ({ id, label: name, searchText: code }));
}

export function itineraryOptions(options?: TicketReceiptOptions) {
  const carriers = options?.carriers.map(receiptCarrier) ?? [];
  const routes = (options?.routes ?? []).map((route) => {
    const mapped = carriers.find((entry) => entry.id === route.details?.carrierId);
    const sector =
      route.sector ??
      options?.sectors.find((entry) => entry.id === route.details?.sectorId)?.name ??
      route.name;
    const code = mapped?.code ?? receiptRoute(route.name).carrier;
    const path = receiptRoute(sector, code);
    return {
      id: route.id,
      code: route.displayCode ?? route.code,
      name: path.route || route.name,
      sector: path.sector || sector,
      carrier: /^[A-Z0-9]{2,3}$/.test(path.carrier) ? path.carrier : undefined,
    };
  });
  return {
    routes,
    carriers,
    routeChoices: routes.map(({ id, name, code }) => ({
      id,
      label: name,
      searchText: code,
      detail: /^(RT-|RTE-)/.test(code) ? undefined : code,
    })),
    carrierChoices: carriers
      .filter((entry) => /^[A-Z0-9]{2,3}$/.test(entry.code))
      .map(({ code, name }) => ({ id: code, label: code + ' · ' + name })),
  };
}

interface Common {
  options: ReturnType<typeof itineraryOptions>;
  booking?: number;
  locked?: boolean;
  pending?: boolean;
}
interface Journey {
  routeId?: string;
  route?: string;
  sector: string;
}

export function RouteFields({
  options,
  booking,
  locked,
  pending,
  journey,
  onChange,
}: Common & {
  journey: Journey;
  onChange: (value: Journey, carrier?: string) => void;
}) {
  const suffix = booking ? ' for booking ' + String(booking) : '';
  const saved = journey.routeId && !options.routes.some((r) => r.id === journey.routeId);
  return (
    <>
      <SearchSelect
        label="Route *"
        ariaLabel={'Route' + suffix}
        validationField={booking ? 'extraBookings.' + String(booking - 2) + '.routeId' : 'routeId'}
        placeholder="Enter route / sector manually"
        searchHint="Route name or code"
        value={journey.routeId}
        options={
          saved && journey.routeId
            ? [
                { id: journey.routeId, label: journey.route ?? journey.sector, detail: 'Saved' },
                ...options.routeChoices,
              ]
            : options.routeChoices
        }
        disabled={locked === true || pending === true}
        onSelect={(id) => {
          if (id === journey.routeId) return;
          const route = options.routes.find((entry) => entry.id === id);
          onChange(
            { routeId: route?.id, route: route?.name, sector: route?.sector ?? '' },
            route?.carrier ?? '',
          );
        }}
      />
      {journey.routeId || locked ? (
        <label>
          Sector
          <input aria-label={'Sector' + suffix} readOnly value={journey.sector} />
        </label>
      ) : (
        input(
          'Sector' + suffix,
          journey.sector,
          (value) => {
            const path = receiptRoute(value);
            if (path.carrier) onChange({ sector: path.sector, route: path.route }, path.carrier);
            else onChange({ sector: value.toUpperCase() });
          },
          {
            caption: 'Sector *',
            field: booking ? 'extraBookings.' + String(booking - 2) + '.sector' : 'sector',
          },
        )
      )}
    </>
  );
}

export function CarrierField({
  options,
  booking,
  locked,
  pending,
  value,
  onSelect,
}: Common & {
  value: string;
  onSelect: (code: string) => void;
}) {
  return (
    <SearchSelect
      label={booking ? 'Carrier *' : 'Carrier'}
      ariaLabel={booking ? 'Carrier for booking ' + String(booking) : 'Default carrier'}
      validationField={booking ? 'extraBookings.' + String(booking - 2) + '.carrier' : 'carrier'}
      placeholder="Select carrier"
      searchHint="Carrier name or code"
      value={value}
      selectedLabel={value}
      pending={pending}
      disabled={locked}
      options={options.carrierChoices}
      onSelect={onSelect}
    />
  );
}
