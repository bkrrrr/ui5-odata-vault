namespace shop;

using { cuid, managed } from '@sap/cds/common';

entity Orders : cuid, managed {
  number    : Integer   @title: 'Order number';
  title     : String    @title: 'Title';
  status    : String(1) @title: 'Status';
  urgent    : Boolean   @title: 'Urgent';
  dueOn     : Date      @title: 'Due on';
  pickup    : Time;
  total     : Decimal(15, 2) @title: 'Total';
  weight    : Double;
  serial    : Int64;
  customer  : Association to Customers;
  items     : Composition of many Items on items.order = $self;
}

entity Items : cuid {
  order    : Association to Orders;
  position : Integer;
  product  : String;
  quantity : Integer;
  price    : Decimal(15, 2);
}

// the server gives the number
entity Customers {
  key ID     : Integer;
      name   : String @title: 'Name';
      city   : String @title: 'City';
      orders : Association to many Orders on orders.customer = $self;
}

// of a second service
entity Stock {
  key product   : String @title: 'Product';
      warehouse : String @title: 'Warehouse';
      amount    : Integer @title: 'Amount';
}

entity Notes {
  key ID   : Integer;
      text : String;
}

// what a customer may order
entity Assortment {
  key customer : Integer;
  key product  : String;
}
