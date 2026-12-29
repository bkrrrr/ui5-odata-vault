using { shop } from '../db/schema';

@path: '/odata/v4/orders'
service OrderService {
  @cds.query.limit: { default: 20, max: 20 }
  entity Orders as projection on shop.Orders;
  entity Items as projection on shop.Items;
  entity Customers as projection on shop.Customers;
  // never fetched by the tests
  entity Notes as projection on shop.Notes;
}

annotate OrderService.Orders with { modifiedAt @odata.etag };
