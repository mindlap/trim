export type ItemStatus = "active" | "archived";

export interface User {
  id: string;
  name: string;
}

export interface Item {
  id: string;
  title: string;
  status: ItemStatus;
  owner: User;
}

export interface NewItem {
  title: string;
  status?: ItemStatus;
  ownerId: string;
}
