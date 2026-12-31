Feature: Offline data

	The app's pages for orders and stock know nothing about it.

	Background:
		Given the server has its sample data
		And I open the site "Offline Data"
		And I should see "Synced" in the row "Orders"

	Scenario: What the app wants to keep is loaded by itself
		Then I should see rows at the "Data on This Device"
			| Data      | Status | Records |
			| Customers | Synced | 6       |
			| Items     | Synced | 69      |
			| Orders    | Synced | 47      |
			| Stock     | Synced | 5       |
		And I should see the text "Online" at the "page header"
		And no errors occurred

	Scenario: Search, filter, sort, load more and open an order offline
		When the device goes offline
		Then I should see "You are offline."
		And I should see the text "Offline" at the "page header"
		And I expect that the button "Sync" is "disabled"
		When I press "Orders" at the "navigation"
		And I write "esk" into the 1. searchfield
		And I press "Enter" key
		Then I should see "Orders (14)"
		When I write "" into the 1. searchfield
		And I press "Enter" key
		Then I should see "Orders (47)"
		When I press the button "Sort by total"
		Then I should see rows at the "table"
			| $row | Number |
			| 1    | 1027   |
		When I press the button "More"
		And I press the row "1043"
		Then I should see "Århus"
		And I should see 3 rows at the "table"
		And no errors occurred

	Scenario: The app starts without the server
		When the server cannot be reached
		And I open the site "Orders"
		Then I should see "Orders (47)"
		And I should see the text "Offline" at the "navigation"
		When I press "Stock" at the "navigation"
		Then I should see 3 rows at the "table"
		And I should see rows at the "table"
			| $row | Product |
			| 1    | Part 0  |

	Scenario: Images are shown without the server
		When the server cannot be reached
		And I open the site "Orders"
		And I press "Stock" at the "navigation"
		Then I should see rows at the "table"
			| $row | Product |
			| 1    | Part 0  |
		And the image in the row "Part 0" is loaded
		And the image in the row "Part 2" is loaded

	Scenario Outline: Change an image: <where>
		Given the device goes <where>
		When I press "Stock" at the "navigation"
		And I will choose a black image
		And I press the 1. button in the row "Part 0"
		And the device is online again
		Then I should not see "not sent" at the "navigation"
		And the server has a black image for "Part 0"
		And no errors occurred

		Examples:
			| where   |
			| offline |
			| online  |

	Scenario: An image that waits to be sent
		Given the device goes offline
		When I press "Stock" at the "navigation"
		And I will choose a black image
		And I press the 1. button in the row "Part 2"
		Then I should see "1 not sent" at the "navigation"
		And the image in the row "Part 2" is black
		When I press "Offline Data" at the "navigation"
		And I press the tab "Changes"
		And I press the row "File Changed"
		Then I should see "File Changed"
		And I should see rows at the "table"
			| Field | My Value            |
			| Image | image/svg+xml, 1 KB |
		When I press the link "Offline Data"
		Then I should see "Not sent yet" in the row "File Changed"

	Scenario: Changes made offline are sent by themselves
		Given the device goes offline
		When I press "Orders" at the "navigation"
		And I press the button "Create"
		Then I should see "1 not sent" at the "navigation"
		When I press the row "1001"
		And I write "Changed offline" into "Title"
		Then I should see "2 not sent" at the "navigation"
		When I press the button "Back"
		And I press the row "1002"
		And I press the button "Delete"
		Then I should see "3 not sent" at the "navigation"
		And I should not see the row "1002"
		When the server cannot be reached
		And I open the site "Offline Data"
		Then I should see "3 not sent" in the row "Orders"
		When I press the tab "Changes"
		Then I should see rows at the "Unsent Changes"
			| Record          | Type    | Status       |
			| New order       | Created | Not sent yet |
			| Changed offline | Changed | Not sent yet |
			|                 | Deleted | Not sent yet |
		When I press the row "Changed offline"
		Then I should see rows at the "Fields"
			| Field | My Value        | Server Value |
			| Title | Changed offline | desk lamp    |
		When the device is online again
		Then I should see "All changes are sent"
		And I should not see "not sent" at the "navigation"
		And the server has the order 1001 with the title "Changed offline"
		And the server has the order 2000 with the title "New order"
		And the server has no order 1002
		And no errors occurred

	Scenario Outline: A conflict is decided on its page: <decision>
		Given the device goes offline
		When I press "Orders" at the "navigation"
		And I press the row "1001"
		And I write "mine" into "Title"
		Then I should see "1 not sent" at the "navigation"
		When someone else gives the order 1001 the title "theirs"
		And the device is online again
		Then I should see "1 to decide" at the "navigation"
		When I press "Offline Data" at the "navigation"
		Then I expect that the tab "Changes" is "selected"
		And I should see "Conflict" in the row "mine"
		When I press the row "mine"
		Then I should see "Someone else has changed this record in the meantime."
		And I should see rows at the "Fields"
			| Field | My Value | Server Value |
			| Title | mine     | theirs       |
		When I press the button "<decision>"
		Then I should see "All changes are sent"
		And I should not see "to decide" at the "navigation"
		And the server has the order 1001 with the title "<title>"
		When I press "Orders" at the "navigation"
		Then I should see "<title>" in the row "1001"

		Examples:
			| decision          | title  |
			| Keep Mine         | mine   |
			| Take the Server's | theirs |

	Scenario: Discard a change that is not sent yet
		Given the device goes offline
		When I press "Orders" at the "navigation"
		And I press the row "1001"
		And I write "mine" into "Title"
		And I press "Offline Data" at the "navigation"
		And I press the tab "Changes"
		And I press the row "mine"
		And I press the button "Discard"
		Then I should see "All changes are sent"
		When I press "Orders" at the "navigation"
		Then I should see "desk lamp" in the row "1001"

	Scenario: Sync, and remove everything
		When I press the button "Sync"
		Then I should see "Synced" in the row "Orders"
		When I press the button "Remove All"
		And I press the button "Remove" at the "dialog"
		Then I should see "Not loaded yet" in the row "Orders"
		And I should not see the row "Items"

	Scenario: A failed sync says why
		When the server cannot be reached
		And I press the button "Sync"
		Then I should see "The server cannot be reached" at the "dialog"

	Scenario: Back leads to where one came from
		When I press "Orders" at the "navigation"
		And I press the row "1001"
		And I press the button "Back"
		Then I should see "Orders (47)"
		When I navigate to the site "Nothing"
		Then I should see "Sorry, we can’t find this page"
