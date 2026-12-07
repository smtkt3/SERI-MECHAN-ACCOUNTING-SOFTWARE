import 'server-only';
import { SaxesParser } from 'saxes';
import { sabreEnsDeliverySchema } from '@erp/contracts';

const soap = 'http://schemas.xmlsoap.org/soap/envelope/';
const ebxml = 'http://www.ebxml.org/namespaces/messageHeader';
const event = 'http://wse.sabre.com/eventing';
const eventing = 'http://schemas.xmlsoap.org/ws/2004/08/eventing';
const addressing = 'http://schemas.xmlsoap.org/ws/2004/08/addressing';

interface Element {
  local: string;
  uri: string;
  text: string;
  children: Element[];
}

function one(parent: Element, uri: string, local: string) {
  const matches = parent.children.filter((child) => child.uri === uri && child.local === local);
  const [match] = matches;
  if (!match || matches.length !== 1) throw new Error('Invalid ENS message structure');
  return match;
}

function value(parent: Element, uri: string, local: string) {
  const element = one(parent, uri, local);
  if (element.children.length) throw new Error('Invalid ENS value');
  return element.text.trim();
}

export function parseSabreEnsXml(xml: string) {
  const parser = new SaxesParser({ xmlns: true });
  const root: Element = { local: '', uri: '', text: '', children: [] };
  const stack = [root];
  let count = 0;
  parser.on('doctype', () => {
    throw new Error('DTD is forbidden');
  });
  parser.on('error', () => {
    throw new Error('Invalid ENS XML');
  });
  parser.on('opentag', (tag) => {
    if (++count > 500 || stack.length > 14) throw new Error('ENS message too complex');
    const element = { local: tag.local, uri: tag.uri, text: '', children: [] };
    stack.at(-1)?.children.push(element);
    stack.push(element);
  });
  parser.on('closetag', () => stack.pop());
  parser.on('text', (data) => {
    const parent = stack.at(-1);
    if (parent) parent.text += data;
  });
  parser.write(xml).close();

  const envelope = one(root, soap, 'Envelope');
  const header = one(envelope, soap, 'Header');
  const metadata = one(header, ebxml, 'MessageHeader');
  if (
    value(metadata, event, 'EventTopic') !== 'WSE.QUEUE.CCC.PNRCHNG' ||
    value(header, addressing, 'Action') !== 'http://wse.sabre.com/EventSource/notification'
  )
    throw new Error('Unsupported ENS topic');
  const content = one(envelope, soap, 'Body');
  if (content.children.length !== 1) throw new Error('Invalid ENS body');
  const payload = content.children[0];
  const changes =
    payload?.uri === event && payload.local === 'BATCH.NOTIFICATION'
      ? payload.children
      : content.children;
  const owners = new Set<string>();
  const references = new Set<string>();
  for (const change of changes) {
    if (change.uri !== event || change.local !== 'CCC.PNRCHNG')
      throw new Error('Unsupported ENS event');
    owners.add(value(change, event, 'OWNPCC'));
    references.add(value(change, event, 'Locator'));
  }
  if (owners.size !== 1) throw new Error('ENS batch must belong to one authorised PCC');
  return sabreEnsDeliverySchema.parse({
    messageId: value(header, addressing, 'MessageID'),
    subscriptionId: value(header, eventing, 'Identifier'),
    subscriberPcc: value(metadata, eventing, 'MySubscription'),
    ownerPcc: [...owners][0],
    references: [...references],
  });
}
