using { shop } from '../db/schema';

// orders with drafts, as Fiori elements apps and RAP services have them
@path: '/odata/v4/drafts'
service DraftService {
  @odata.draft.enabled
  entity Orders as select from shop.Orders mixin {
    products : Association to many shop.Assortment on products.customer = $projection.customer_ID;
  } into { *, customer.ID as customer_ID, products };
  entity Items as projection on shop.Items;
  @readonly entity Customers as projection on shop.Customers;
  @readonly entity Assortment as projection on shop.Assortment;
}

annotate DraftService.Orders with { modifiedAt @odata.etag };
