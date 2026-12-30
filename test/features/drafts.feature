Feature: Orders with drafts

	The app starts, saves and discards drafts with the service's own actions, with and without the server.

	Background:
		Given the server has its sample data
		And I open the site "Offline Data (Drafts)"
		And I should see "Synced" in the row "Drafts"
		And I press "Orders" at the "navigation"

	Scenario Outline: Edit an order and its items: <where>
		Given the device goes <where>
		When I press the row "1003"
		And I press the button "Edit"
		And I write "Edited" into "Title"
		And I write "7" into the 2. textbox at the "table"
		And I press the 2. button at the "table"
		Then I should see 2 rows at the "table"
		When I press the button "Add"
		And I write "Part 9" into the 5. textbox at the "table"
		And I write "2" into the 6. textbox at the "table"
		And I press "Orders" at the "navigation"
		Then I should see "Draft" in the row "1003"
		And I should see "Edited" in the row "1003"
		And the server has the order 1003 with the title "O'Neill board"
		When I press the row "1003"
		And I press the button "Save" at the "page footer"
		Then I should see the button "Edit"
		And I should see rows at the "table"
			| Product | Quantity |
			| Part 3  | 7        |
			| Part 0  | 6        |
			| Part 9  | 2        |
		When the device is online again
		Then I should not see "not sent" at the "navigation"
		And the server has the order 1003 with the title "Edited"
		And the server has the order 1003 with the items:
			| Product | Quantity |
			| Part 3  | 7        |
			| Part 0  | 6        |
			| Part 9  | 2        |
		And no errors occurred

		Examples:
			| where   |
			| offline |
			| online  |

	Scenario: An unfinished draft is still there after a restart, and can be discarded
		Given the device goes offline
		When I press the row "1003"
		And I press the button "Edit"
		And I write "Half" into "Title"
		And the server cannot be reached
		And I open the site "Draft Orders"
		Then I should see "Draft" in the row "1003"
		And I should not see "not sent" at the "navigation"
		When I press the row "1003"
		Then the value of the textbox "Title" is "Half"
		When I press the button "Cancel" at the "page footer"
		And I press the button "Discard" at the "dialog"
		Then I should see "O'Neill board"
		And I should see the button "Edit"
		When I press "Orders" at the "navigation"
		Then I should not see "Draft" in the row "1003"

	Scenario: A new order is a draft until it is saved
		Given the device goes offline
		When I press the button "Create"
		And I press the button "Add"
		And I write "Part 1" into the 1. textbox at the "table"
		And I write "3" into the 2. textbox at the "table"
		And I write "Made offline" into "Title"
		And I press the button "Save" at the "page footer"
		Then I should see the button "Edit"
		And I should see "2 not sent" at the "navigation"
		When the device is online again
		Then I should not see "not sent" at the "navigation"
		And the server has the order 2000 with the title "Made offline"
		And the server has the order 2000 with the items:
			| Product | Quantity |
			| Part 1  | 3        |

	Scenario: Someone else changed only an item meanwhile: a conflict of the order
		Given the device goes offline
		When I press the row "1003"
		And I press the button "Edit"
		And I write "Mine" into "Title"
		And I press the button "Save" at the "page footer"
		Then I should see "1 not sent" at the "navigation"
		When someone else changes the product of the 1. item of the order 1003 to "Theirs"
		And the device is online again
		Then I should see "1 to decide" at the "navigation"
		When I press "Offline Data" at the "navigation"
		And I press the row "Mine"
		And I press the button "Keep Mine"
		Then I should see "All changes are sent"
		And the server has the order 1003 with the title "Mine"
		And the server has the order 1003 with the items:
			| Product | Quantity |
			| Theirs  | 0        |
			| Part 4  | 3        |
			| Part 0  | 6        |

	Scenario: A draft that was started with the server is finished without it
		When I press the row "1003"
		And I press the button "Edit"
		And I write "Started online" into "Title"
		And I press "Offline Data" at the "navigation"
		Then I should see "1" in the row "Drafts"
		When the device goes offline
		And I press "Orders" at the "navigation"
		And I press the row "1003"
		And I write "Finished offline" into "Title"
		And I press the button "Save" at the "page footer"
		Then I should see the button "Edit"
		And I should see "2 not sent" at the "navigation"
		When I press "Offline Data" at the "navigation"
		And I press the tab "Changes"
		Then I should see rows at the "Unsent Changes"
			| Record           | Type        | Status       |
			| Finished offline | Changed     | Not sent yet |
			| Finished offline | Draft Saved | Not sent yet |
		And the server has the order 1003 with the title "O'Neill board"
		When the device is online again
		Then I should see "All changes are sent"
		And the server has the order 1003 with the title "Finished offline"
		And no errors occurred
