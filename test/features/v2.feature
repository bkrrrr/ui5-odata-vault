Feature: Offline data with an OData V2 model

	Scenario: Search, change, create and delete offline; all is sent once online
		Given the server has its sample data
		And I open the site "Offline Data (V2)"
		And I should see "Synced" in the row "Orders"
		And I should see "47" in the row "Orders"
		When the device goes offline
		And I press "Orders" at the "navigation"
		And I write "esk" into the 1. searchfield
		And I press "Enter" key
		Then I should see "Orders (14)"
		And I should see rows
			| Number | Customer   | Due on       |
			| 1001   | Customer E | Feb 15, 2026 |
		When I write "My desk" into the 1. textbox in the row "1001"
		And I press the button "Save"
		Then I should see "1 not sent" at the "navigation"
		When I press the 1. radio in the row "1009"
		And I press the button "Delete"
		Then I should see "2 not sent" at the "navigation"
		When I write "" into the 1. searchfield
		And I press "Enter" key
		And I press the button "Create"
		Then I should see "3 not sent" at the "navigation"
		And I should see "Orders (47)"
		When the device is online again
		Then I should not see "not sent" at the "navigation"
		And the value of the 1. textbox in the row "1001" is "My desk"
		And the server has the order 1001 with the title "My desk"
		And the server has the order 2000 with the title "New order"
		And the server has no order 1009
		And no errors occurred
